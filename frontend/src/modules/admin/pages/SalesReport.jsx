import React, { useEffect, useState } from "react";
import SalesReportView from "@shared/components/SalesReportView";
import { adminStoreOpsApi } from "../services/api/storeOpsApi";

/** Admin: app sales per item/variant, all stores combined or one store, any day or range. */
const SalesReport = () => {
  const [sellers, setSellers] = useState([]);

  useEffect(() => {
    adminStoreOpsApi
      .getSalesReportSellers()
      .then((res) => {
        const list = res.data?.results ?? res.data?.result;
        setSellers(Array.isArray(list) ? list : []);
      })
      .catch(() => setSellers([]));
  }, []);

  return (
    <div className="space-y-5 pb-10">
      <div>
        <h1 className="text-2xl font-black text-slate-900">Sales Report</h1>
        <p className="text-sm text-slate-500 mt-1">
          What sold through the app: all stores together or one store, for any day or date range.
        </p>
      </div>
      <SalesReportView fetchReport={adminStoreOpsApi.getSalesReport} sellers={sellers} />
    </div>
  );
};

export default SalesReport;
