// Delivery partner KYC documents, in the order they are shown.
// `key` is the stored name; `field` is the upload field name used at signup.
// `aadhar` and `drivingLicense` hold the front side.
export const DELIVERY_DOCUMENTS = [
  { key: "aadhar", field: "aadhar", title: "Aadhar Card (Front)" },
  { key: "aadharBack", field: "aadharBack", title: "Aadhar Card (Back)" },
  { key: "pan", field: "pan", title: "PAN Card" },
  { key: "drivingLicense", field: "dl", title: "Driving License (Front)" },
  { key: "drivingLicenseBack", field: "dlBack", title: "Driving License (Back)" },
  { key: "bankPassbook", field: "bankPassbook", title: "Bank Passbook (First Page)" },
];
