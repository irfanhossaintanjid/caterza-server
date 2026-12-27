export const BOOKING_STATUS_ORDER = ["pending", "confirmed", "rejected", "completed", "cancelled"];

function buildSixMonthTemplate(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1));
    return {
      key: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`,
      month: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
      amount: 0,
    };
  });

  return { start, months };
}

function safeNumericAmountExpression(fields = ["$amount", "$totalAmount"]) {
  const nested = fields.reduceRight((acc, field) => ({ $ifNull: [field, acc] }), 0);
  return {
    $convert: {
      input: nested,
      to: "double",
      onError: 0,
      onNull: 0,
    },
  };
}

function safePaymentDateExpression() {
  return {
    $convert: {
      input: { $ifNull: ["$paidAt", { $ifNull: ["$paymentDate", "$createdAt"] }] },
      to: "date",
      onError: null,
      onNull: null,
    },
  };
}

function effectivePaymentStatusStages() {
  return [
    {
      $lookup: {
        from: "payments",
        let: { bidObj: "$_id", bidStr: { $toString: "$_id" } },
        pipeline: [
          {
            $match: {
              $expr: {
                $in: ["$bookingId", ["$$bidObj", "$$bidStr"]],
              },
            },
          },
          { $project: { status: 1 } },
        ],
        as: "linkedPayments",
      },
    },
    {
      $addFields: {
        effectivePaymentStatus: {
          $let: {
            vars: {
              statuses: {
                $concatArrays: [
                  [{ $ifNull: ["$paymentStatus", "unpaid"] }],
                  { $map: { input: "$linkedPayments", as: "payment", in: { $ifNull: ["$$payment.status", "unpaid"] } } },
                ],
              },
            },
            in: {
              $switch: {
                branches: [
                  { case: { $in: ["paid", "$$statuses"] }, then: "paid" },
                  { case: { $in: ["refunded", "$$statuses"] }, then: "refunded" },
                  { case: { $in: ["pending", "$$statuses"] }, then: "pending" },
                  { case: { $in: ["failed", "$$statuses"] }, then: "failed" },
                ],
                default: "unpaid",
              },
            },
          },
        },
        numericTotalAmount: safeNumericAmountExpression(["$totalAmount"]),
      },
    },
  ];
}

export async function aggregateMonthlyRevenue(paymentsCollection, matchFilter = {}, now = new Date()) {
  const { start, months } = buildSixMonthTemplate(now);
  const rows = await paymentsCollection.aggregate([
    { $match: { ...matchFilter, status: "paid" } },
    {
      $addFields: {
        effectiveDate: safePaymentDateExpression(),
        numericAmount: safeNumericAmountExpression(),
      },
    },
    {
      $match: {
        effectiveDate: { $gte: start },
      },
    },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$effectiveDate", timezone: "UTC" } },
        amount: { $sum: "$numericAmount" },
      },
    },
    { $sort: { _id: 1 } },
  ]).toArray();

  const rowMap = new Map(rows.map((row) => [row._id, Number(row.amount) || 0]));
  return months.map((month) => ({
    ...month,
    amount: rowMap.get(month.key) || 0,
  }));
}

export async function aggregatePaymentSummary(paymentsCollection, matchFilter = {}) {
  const [summary] = await paymentsCollection.aggregate([
    { $match: matchFilter },
    {
      $addFields: {
        numericAmount: safeNumericAmountExpression(),
        normalizedStatus: {
          $cond: [
            { $in: ["$status", ["pending", "paid", "failed", "refunded"]] },
            "$status",
            "pending",
          ],
        },
        normalizedMethod: {
          $ifNull: ["$paymentMethod", { $ifNull: ["$method", { $ifNull: ["$gateway", "$provider"] }] }],
        },
      },
    },
    {
      $group: {
        _id: null,
        totalRevenueReceived: {
          $sum: { $cond: [{ $eq: ["$normalizedStatus", "paid"] }, "$numericAmount", 0] },
        },
        successfulTransactions: {
          $sum: { $cond: [{ $eq: ["$normalizedStatus", "paid"] }, 1, 0] },
        },
        pendingTransactions: {
          $sum: { $cond: [{ $eq: ["$normalizedStatus", "pending"] }, 1, 0] },
        },
        failedTransactions: {
          $sum: { $cond: [{ $eq: ["$normalizedStatus", "failed"] }, 1, 0] },
        },
        refundedTransactions: {
          $sum: { $cond: [{ $eq: ["$normalizedStatus", "refunded"] }, 1, 0] },
        },
        methods: { $addToSet: "$normalizedMethod" },
      },
    },
  ]).toArray();

  const methods = (summary?.methods || []).filter((method) => typeof method === "string" && method.trim()).sort();
  return {
    totalRevenueReceived: Number(summary?.totalRevenueReceived) || 0,
    successfulTransactions: Number(summary?.successfulTransactions) || 0,
    pendingTransactions: Number(summary?.pendingTransactions) || 0,
    failedTransactions: Number(summary?.failedTransactions) || 0,
    refundedTransactions: Number(summary?.refundedTransactions) || 0,
    methods,
  };
}

export async function aggregatePlatformStats({ usersCollection, packagesCollection, bookingsCollection }) {
  const [userRows, packageRows, bookingRows] = await Promise.all([
    usersCollection.aggregate([
      { $match: { role: { $in: ["customer", "manager"] } } },
      { $group: { _id: "$role", count: { $sum: 1 } } },
    ]).toArray(),
    packagesCollection.aggregate([
      { $match: { isActive: { $ne: false } } },
      { $count: "count" },
    ]).toArray(),
    bookingsCollection.aggregate([
      {
        $group: {
          _id: null,
          totalBookings: { $sum: 1 },
          completedEvents: {
            $sum: { $cond: [{ $eq: ["$bookingStatus", "completed"] }, 1, 0] },
          },
        },
      },
    ]).toArray(),
  ]);

  const userCounts = new Map(userRows.map((row) => [row._id, Number(row.count) || 0]));
  const bookingTotals = bookingRows[0];

  return {
    registeredCustomers: userCounts.get("customer") || 0,
    cateringManagers: userCounts.get("manager") || 0,
    cateringPackages: Number(packageRows[0]?.count) || 0,
    totalBookings: Number(bookingTotals?.totalBookings) || 0,
    completedEvents: Number(bookingTotals?.completedEvents) || 0,
  };
}

export async function aggregateBookingDistribution(bookingsCollection, matchFilter = {}) {
  const rows = await bookingsCollection.aggregate([
    { $match: matchFilter },
    {
      $addFields: {
        normalizedStatus: {
          $switch: {
            branches: [
              { case: { $in: ["$bookingStatus", ["preparation", "in_progress"]] }, then: "confirmed" },
              { case: { $in: ["$bookingStatus", BOOKING_STATUS_ORDER] }, then: "$bookingStatus" },
            ],
            default: "pending",
          },
        },
      },
    },
    {
      $group: {
        _id: "$normalizedStatus",
        count: { $sum: 1 },
      },
    },
  ]).toArray();

  const counts = new Map(rows.map((row) => [row._id, Number(row.count) || 0]));
  return BOOKING_STATUS_ORDER.map((status) => ({ status, count: counts.get(status) || 0 }));
}

export async function aggregateBookingsPerManager(bookingsCollection, matchFilter = {}) {
  return bookingsCollection.aggregate([
    { $match: { ...matchFilter, managerId: { $ne: null } } },
    {
      $group: {
        _id: { $toString: "$managerId" },
        totalBookings: { $sum: 1 },
        confirmedBookings: {
          $sum: { $cond: [{ $in: ["$bookingStatus", ["confirmed", "preparation", "in_progress"]] }, 1, 0] },
        },
        completedEvents: {
          $sum: { $cond: [{ $eq: ["$bookingStatus", "completed"] }, 1, 0] },
        },
      },
    },
    { $sort: { totalBookings: -1, _id: 1 } },
  ]).toArray();
}

export async function aggregatePopularPackages(bookingsCollection, limit = 5) {
  return bookingsCollection.aggregate([
    {
      $project: {
        packageName: { $ifNull: ["$packageSnapshot.name", "$packageName"] },
        category: { $ifNull: ["$packageSnapshot.category", "$packageCategory"] },
      },
    },
    { $match: { packageName: { $nin: [null, ""] } } },
    { $group: { _id: "$packageName", category: { $first: "$category" }, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: limit },
  ]).toArray();
}

export async function aggregateCompletedAwaitingPayment(bookingsCollection, matchFilter = {}, { limit = 10, sort = { eventDate: -1, createdAt: -1 } } = {}) {
  const [facetResult] = await bookingsCollection.aggregate([
    { $match: { ...matchFilter, bookingStatus: "completed" } },
    ...effectivePaymentStatusStages(),
    {
      $match: {
        effectivePaymentStatus: { $nin: ["paid", "refunded"] },
      },
    },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              totalAmount: { $sum: "$numericTotalAmount" },
            },
          },
        ],
        bookings: [
          { $sort: sort },
          ...(limit > 0 ? [{ $limit: limit }] : []),
          { $project: { linkedPayments: 0, numericTotalAmount: 0 } },
        ],
      },
    },
  ]).toArray();

  const summary = facetResult?.summary?.[0];
  return {
    count: Number(summary?.count) || 0,
    totalAmount: Number(summary?.totalAmount) || 0,
    bookings: facetResult?.bookings || [],
  };
}

export async function aggregateManagerBookingOverview(bookingsCollection, matchFilter = {}) {
  const [facetResult] = await bookingsCollection.aggregate([
    { $match: matchFilter },
    {
      $facet: {
        counts: [
          {
            $group: {
              _id: null,
              totalBookingRequests: { $sum: 1 },
              confirmedBookings: {
                $sum: { $cond: [{ $eq: ["$bookingStatus", "confirmed"] }, 1, 0] },
              },
              completedEvents: {
                $sum: { $cond: [{ $eq: ["$bookingStatus", "completed"] }, 1, 0] },
              },
            },
          },
        ],
        paidBookingsCount: [
          ...effectivePaymentStatusStages(),
          { $match: { effectivePaymentStatus: "paid" } },
          { $count: "count" },
        ],
      },
    },
  ]).toArray();

  const counts = facetResult?.counts?.[0];
  return {
    totalBookingRequests: Number(counts?.totalBookingRequests) || 0,
    confirmedBookings: Number(counts?.confirmedBookings) || 0,
    completedEvents: Number(counts?.completedEvents) || 0,
    paidBookingsCount: Number(facetResult?.paidBookingsCount?.[0]?.count) || 0,
  };
}

export async function aggregatePaymentsByManagerBookings(bookingsCollection, managerMatchFilter = {}, now = new Date()) {
  const { start, months } = buildSixMonthTemplate(now);
  const [facetResult] = await bookingsCollection.aggregate([
    { $match: managerMatchFilter },
    {
      $project: {
        _id: 1,
        bookingIdStr: { $toString: "$_id" },
        bookingTotal: safeNumericAmountExpression(["$totalAmount"]),
      },
    },
    {
      $lookup: {
        from: "payments",
        let: { bidObj: "$_id", bidStr: "$bookingIdStr" },
        pipeline: [
          { $match: { $expr: { $in: ["$bookingId", ["$$bidObj", "$$bidStr"]] } } },
          {
            $project: {
              status: 1,
              numericAmount: safeNumericAmountExpression(),
              effectiveDate: safePaymentDateExpression(),
            },
          },
        ],
        as: "payments",
      },
    },
    { $unwind: "$payments" },
    {
      $addFields: {
        paymentStatus: { $ifNull: ["$payments.status", "unpaid"] },
        paymentAmount: {
          $cond: [
            { $gt: ["$payments.numericAmount", 0] },
            "$payments.numericAmount",
            "$bookingTotal",
          ],
        },
        paymentDate: "$payments.effectiveDate",
      },
    },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              totalRevenueReceived: {
                $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$paymentAmount", 0] },
              },
              successfulTransactions: {
                $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] },
              },
              pendingPayments: {
                $sum: { $cond: [{ $eq: ["$paymentStatus", "pending"] }, 1, 0] },
              },
            },
          },
        ],
        monthly: [
          {
            $match: {
              paymentStatus: "paid",
              paymentDate: { $gte: start },
            },
          },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$paymentDate", timezone: "UTC" } },
              amount: { $sum: "$paymentAmount" },
            },
          },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ]).toArray();

  const summary = facetResult?.summary?.[0];
  const monthlyMap = new Map((facetResult?.monthly || []).map((row) => [row._id, Number(row.amount) || 0]));

  return {
    totalRevenueReceived: Number(summary?.totalRevenueReceived) || 0,
    successfulTransactions: Number(summary?.successfulTransactions) || 0,
    pendingPayments: Number(summary?.pendingPayments) || 0,
    monthlyRevenue: months.map((month) => ({
      ...month,
      amount: monthlyMap.get(month.key) || 0,
    })),
  };
}
