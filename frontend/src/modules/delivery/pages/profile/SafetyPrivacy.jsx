import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, UserPlus, Phone, Trash2, Shield, Lock, Eye } from "lucide-react";
import Button from "@/shared/components/ui/Button";
import Card from "@/shared/components/ui/Card";
import Input from "@/shared/components/ui/Input";
import { toast } from "sonner";
import { useSettings } from "@core/context/SettingsContext";
import { useAuth } from "@core/context/AuthContext";
import { deliveryApi } from "../../services/deliveryApi";

const SafetyPrivacy = () => {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const appName = settings?.appName || "App";

  const { user, refreshUser } = useAuth();
  const contacts = user?.emergencyContacts || [];

  const [newContact, setNewContact] = useState({ name: "", phone: "" });
  const [showAddContact, setShowAddContact] = useState(false);
  const [saving, setSaving] = useState(false);

  // Older builds cached demo contacts on the device; drop them.
  React.useEffect(() => {
    localStorage.removeItem("emergencyContacts");
  }, []);

  const saveContacts = async (next, successMessage) => {
    try {
      setSaving(true);
      await deliveryApi.updateProfile({
        emergencyContacts: next.map(({ name, phone }) => ({ name, phone })),
      });
      await refreshUser();
      toast.success(successMessage);
      return true;
    } catch (error) {
      toast.error(error.response?.data?.message || "Could not save contacts");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleAddContact = async () => {
    const name = newContact.name.trim();
    if (!name || newContact.phone.length !== 10) {
      return toast.error("Enter a name and a 10 digit phone number");
    }
    const saved = await saveContacts(
      [...contacts, { name, phone: newContact.phone }],
      "Emergency contact added!",
    );
    if (saved) {
      setNewContact({ name: "", phone: "" });
      setShowAddContact(false);
    }
  };

  const handleRemoveContact = (index) => {
    saveContacts(contacts.filter((_, i) => i !== index), "Contact removed");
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
          <h1 className="ds-h3 text-gray-900">Safety & Privacy</h1>
        </div>
      </div>

      <div className="p-4 max-w-lg mx-auto space-y-6">
        {/* Emergency Contacts */}
        <section>
          <h2 className="text-lg font-bold text-gray-900 mb-3 flex items-center">
            <Shield size={20} className="mr-2 text-primary" /> Emergency Contacts
          </h2>
          <p className="text-sm text-gray-500 mb-4">
            People to reach if something happens to you during a delivery.
          </p>

          <div className="space-y-3">
            {contacts.length === 0 && (
              <p className="text-sm text-gray-400 text-center py-2">No emergency contacts added yet.</p>
            )}
            {contacts.map((contact, index) => (
              <Card key={`${contact.phone}-${index}`} className="p-4 flex justify-between items-center">
                <div>
                  <h4 className="font-bold text-gray-800">{contact.name}</h4>
                  <p className="text-sm text-gray-500 flex items-center mt-1">
                    <Phone size={14} className="mr-1" /> {contact.phone}
                  </p>
                </div>
                <Button 
                  variant="ghost" 
                  size="icon" 
                  className="text-red-500 hover:bg-red-50 flex-shrink-0"
                  disabled={saving}
                  onClick={() => handleRemoveContact(index)}
                >
                  <Trash2 size={18} />
                </Button>
              </Card>
            ))}

            {showAddContact ? (
              <Card className="p-4 border-dashed border-2 border-gray-200 bg-gray-50">
                <Input 
                  placeholder="Name (e.g. Wife, Brother)" 
                  value={newContact.name}
                  onChange={(e) => setNewContact({...newContact, name: e.target.value.replace(/[^a-zA-Z\s]/g, '')})}
                  className="mb-3 bg-white"
                />
                <Input 
                  placeholder="Phone Number (10 digits)" 
                  value={newContact.phone}
                  onChange={(e) => setNewContact({...newContact, phone: e.target.value.replace(/\D/g, '')})}
                  className="mb-3 bg-white"
                  maxLength={10}
                />
                <div className="flex space-x-2">
                  <Button size="sm" onClick={handleAddContact} disabled={saving} className="flex-1">Save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setShowAddContact(false)} className="flex-1">Cancel</Button>
                </div>
              </Card>
            ) : contacts.length < 5 && (
              <Button 
                variant="outline" 
                className="w-full border-dashed border-gray-300 text-gray-500 hover:border-primary hover:text-primary"
                onClick={() => setShowAddContact(true)}
              >
                <UserPlus size={18} className="mr-2" /> Add New Contact
              </Button>
            )}
          </div>
        </section>

        {/* Privacy Settings */}
        <section>
          <h2 className="text-lg font-bold text-gray-900 mb-3 flex items-center">
            <Lock size={20} className="mr-2 text-primary" /> Privacy Settings
          </h2>
          <Card className="divide-y divide-gray-100">
            {[
              ["Live Location", "Customers can track you during delivery"],
              ["Profile Visibility", "Customers can see your name and photo"],
            ].map(([title, description]) => (
              <div key={title} className="p-4 flex justify-between items-center gap-3">
                <div>
                  <h4 className="font-medium text-gray-800">{title}</h4>
                  <p className="text-xs text-gray-500">{description}</p>
                </div>
                <span className="flex-shrink-0 text-brand-600 bg-brand-50 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">
                  Always on
                </span>
              </div>
            ))}
          </Card>
        </section>

        <div className="bg-brand-50 p-4 rounded-xl flex items-start">
          <Eye size={20} className="text-brand-600 mr-3 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-brand-800">
            {appName} values your privacy. Your location is only shared while you are on an active delivery.
          </p>
        </div>
      </div>
    </div>
  );
};

export default SafetyPrivacy;
