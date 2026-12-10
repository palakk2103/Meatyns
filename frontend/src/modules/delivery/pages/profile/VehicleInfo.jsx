import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Truck, ShieldCheck, FileText, AlertCircle } from "lucide-react";
import Card from "@/shared/components/ui/Card";
import { useAuth } from "@core/context/AuthContext";
import { useSettings } from "@core/context/SettingsContext";

const VehicleInfo = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { settings } = useSettings();
  const appName = settings?.appName || "App";

  const plateNumber = user?.vehicleNumber || "Not Assigned";
  const licenseNumber = user?.drivingLicenseNumber || "Not Available";

  return (
    <div className="min-h-screen bg-gray-50 pb-24 pt-[72px]">
      {/* Header */}
      <div className="bg-white shadow-sm fixed top-0 w-full max-w-md inset-x-0 mx-auto z-30">
        <div className="flex items-center p-4">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-full hover:bg-gray-100 transition-colors mr-2"
          >
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <h1 className="ds-h3 text-gray-900">Vehicle Information</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-6">
        {/* Vehicle Card */}
        <Card className="p-5 bg-gradient-to-br from-gray-900 to-gray-800 text-white border-none shadow-xl">
          <div className="flex justify-between items-start mb-6">
            <div>
              <p className="text-gray-400 text-xs uppercase tracking-wider font-bold mb-1">Vehicle Details</p>
              <h3 className="text-2xl font-bold">{plateNumber}</h3>
              <p className="text-gray-300 capitalize">{user?.vehicleType || "Not Specified"}</p>
            </div>
            <div className="bg-white/10 p-2 rounded-full backdrop-blur-sm">
              <Truck size={24} className="text-white" />
            </div>
          </div>
        </Card>

        {/* Driving License */}
        <Card className="p-4 border border-gray-100">
          <div className="flex justify-between items-start">
            <div className="flex items-start">
              <div className="p-2 rounded-lg mr-3 bg-brand-50 text-brand-600">
                <FileText size={20} />
              </div>
              <div>
                <h4 className="font-bold text-gray-800 text-sm">Driving License</h4>
                <p className="text-xs text-gray-500 mt-0.5">{licenseNumber}</p>
              </div>
            </div>
            {user?.isVerified && user?.documents?.drivingLicense && (
              <div className="flex items-center text-brand-600 bg-brand-50 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">
                <ShieldCheck size={12} className="mr-1" /> Verified
              </div>
            )}
          </div>
        </Card>

        <div className="bg-brand-50 p-4 rounded-xl flex items-start">
          <AlertCircle size={20} className="text-brand-600 mr-3 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-brand-800">
            To change your vehicle details, please visit the nearest {appName} Partner Center with your original documents.
          </p>
        </div>
      </div>
    </div>
  );
};

export default VehicleInfo;
