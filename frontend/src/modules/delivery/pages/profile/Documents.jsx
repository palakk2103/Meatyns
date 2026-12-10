import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, FileCheck, XCircle, Clock } from "lucide-react";
import Button from "@/shared/components/ui/Button";
import Card from "@/shared/components/ui/Card";
import { useAuth } from "@core/context/AuthContext";

// Documents collected at signup. Admin reviews them together with the application.
const DOCUMENT_TYPES = [
  { key: "aadhar", title: "Aadhar Card" },
  { key: "pan", title: "PAN Card" },
  { key: "drivingLicense", title: "Driving License" },
];

const Documents = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [previewDoc, setPreviewDoc] = useState(null);

  const docs = DOCUMENT_TYPES.map((doc) => ({
    ...doc,
    url: user?.documents?.[doc.key] || "",
  }));

  const getStatusBadge = (url) => {
    if (!url) {
      return (
        <span className="flex items-center text-gray-500 bg-gray-100 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">
          Not uploaded
        </span>
      );
    }
    return user?.isVerified ? (
      <span className="flex items-center text-brand-600 bg-brand-50 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">
        <FileCheck size={12} className="mr-1" /> Verified
      </span>
    ) : (
      <span className="flex items-center text-yellow-600 bg-yellow-50 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">
        <Clock size={12} className="mr-1" /> Pending
      </span>
    );
  };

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
          <h1 className="ds-h3 text-gray-900">My Documents</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-4">
        {docs.map((doc) => (
          <Card key={doc.key} className="p-4 border border-gray-100">
            <div className="flex justify-between items-start mb-2">
              <h4 className="font-bold text-gray-800">{doc.title}</h4>
              {getStatusBadge(doc.url)}
            </div>

            {doc.url && (
              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs h-8"
                onClick={() => setPreviewDoc(doc)}
              >
                View File
              </Button>
            )}
          </Card>
        ))}
      </div>

      {/* Document Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl flex flex-col">
            <div className="p-4 border-b flex justify-between items-center bg-gray-50">
              <h3 className="font-bold text-gray-900">{previewDoc.title}</h3>
              <button 
                onClick={() => setPreviewDoc(null)}
                className="p-2 bg-gray-200 rounded-full hover:bg-gray-300 text-gray-700"
              >
                <XCircle size={20} />
              </button>
            </div>
            <div className="p-4 flex flex-col items-center justify-center bg-gray-100 min-h-[300px] gap-3">
              <img
                src={previewDoc.url}
                alt={previewDoc.title}
                className="rounded-lg border shadow-sm max-w-full max-h-[60vh] object-contain"
              />
              <a
                href={previewDoc.url}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-semibold text-brand-600 underline"
              >
                Open full file
              </a>
            </div>
            <div className="p-4 border-t bg-white">
              <Button className="w-full" onClick={() => setPreviewDoc(null)}>
                Close Preview
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Documents;
