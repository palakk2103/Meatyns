import handleResponse from "../../utils/helper.js";
import getPagination from "../../utils/pagination.js";
import {
  getCashSettlementHistoryData,
  getDeliveryCashBalancesData,
  getRiderCashDetailsData,
  // [DISABLED - admin settle not reconciling] settleRiderCashEntry only wrote a
  // Transaction; rider wallet and orders stayed pending. Restore by
  // uncommenting this and the old body of settleRiderCash below.
  // settleRiderCashEntry,
} from "../../services/admin/cashService.js";
import { settleRiderCashByAdmin } from "../../services/finance/codRemittanceService.js";

export const getDeliveryCashBalances = async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 200,
    });

    const data = await getDeliveryCashBalancesData({ page, limit, skip });
    return handleResponse(res, 200, "Cash balances fetched", data);
  } catch (error) {
    console.error("Aggregation Error:", error);
    return handleResponse(res, 500, error.message);
  }
};

export const settleRiderCash = async (req, res) => {
  try {
    const { riderId, amount, method } = req.body;
    if (!riderId) {
      return handleResponse(res, 400, "Missing riderId or invalid amount");
    }
    const result = await settleRiderCashByAdmin({
      riderId,
      amount: Number(amount),
      method,
      actorId: req.user?.id || null,
    });

    if (!result) {
      return handleResponse(res, 404, "Rider not found");
    }

    return handleResponse(res, 201, "Cash settled successfully", {
      ...(result.transaction?.toObject?.() || {}),
      totalSettled: result.totalSettled,
      orders: result.settledOrders,
    });
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }

  // [DISABLED - admin settle not reconciling] old body:
  // const { riderId, amount, method } = req.body;
  // const settlement = await settleRiderCashEntry({ riderId, amount, method });
  // if (!settlement) {
  //   return handleResponse(res, 404, "Rider not found");
  // }
  // return handleResponse(res, 201, "Cash settled successfully", settlement);
};

export const getRiderCashDetails = async (req, res) => {
  try {
    const { id: riderId } = req.params;
    const formatted = await getRiderCashDetailsData(riderId);
    return handleResponse(res, 200, "Rider cash details fetched", formatted);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getCashSettlementHistory = async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 200,
    });

    const data = await getCashSettlementHistoryData({ page, limit, skip });
    return handleResponse(res, 200, "Settlement history fetched", data);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
