import React from "react";
import SalesReportView from "@shared/components/SalesReportView";
import { sellerApi } from "../services/sellerApi";

/** Seller: what sold through the app today (or any day / date range). */
const SalesReport = () => (
  <div className="space-y-5 pb-10">
    <div>
      <h1 className="text-2xl font-black text-slate-900">Online Sales</h1>
      <p className="text-sm text-slate-500 mt-1">
        Which item and size sold how much through the app. Pick any day or a date range.
      </p>
    </div>
    <SalesReportView fetchReport={sellerApi.getSalesReport} />
  </div>
);

export default SalesReport;
