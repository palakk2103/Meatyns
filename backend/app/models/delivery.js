import mongoose from "mongoose";
import bcrypt from "bcrypt";

// Admin review of a single document after the rider is approved.
const documentReviewSchema = new mongoose.Schema(
    {
        status: { type: String, enum: ["pending", "approved", "rejected"] },
        reason: { type: String, trim: true, default: "" },
        updatedAt: { type: Date },
    },
    { _id: false },
);

const deliverySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },

        phone: {
            type: String,
            required: true,
            unique: true,
        },

        vehicleType: {
            type: String,
            enum: ["bike", "cycle", "scooter"],
            default: "bike",
        },

        email: {
            type: String,
            trim: true,
            lowercase: true,
        },

        password: {
            type: String,
            select: false,
        },

        address: {
            type: String,
            trim: true,
        },

        accountHolder: {
            type: String,
            trim: true,
        },

        accountNumber: {
            type: String,
            trim: true,
        },

        ifsc: {
            type: String,
            trim: true,
        },

        // Identity numbers typed at signup. Hidden unless a query asks for them.
        aadharNumber: {
            type: String,
            trim: true,
            select: false,
        },

        panNumber: {
            type: String,
            trim: true,
            uppercase: true,
            select: false,
        },

        documentReviews: {
            aadhar: documentReviewSchema,
            aadharBack: documentReviewSchema,
            pan: documentReviewSchema,
            drivingLicense: documentReviewSchema,
            drivingLicenseBack: documentReviewSchema,
            bankPassbook: documentReviewSchema,
        },

        documents: {
            // aadhar and drivingLicense hold the front side.
            aadhar: { type: String },
            aadharBack: { type: String },
            pan: { type: String },
            drivingLicense: { type: String },
            drivingLicenseBack: { type: String },
            bankPassbook: { type: String },
        },

        dob: {
            type: String,
            trim: true,
        },

        bloodGroup: {
            type: String,
            trim: true,
        },

        emergencyContacts: [
            {
                _id: false,
                name: { type: String, required: true, trim: true },
                phone: { type: String, required: true, trim: true },
            },
        ],

        vehicleNumber: {
            type: String,
            trim: true,
        },

        drivingLicenseNumber: {
            type: String,
            trim: true,
        },

        currentArea: {
            type: String,
            trim: true,
        },
        profileImage: {
            type: String,
            trim: true,
        },

        isVerified: {
            type: Boolean,
            default: false,
        },

        phoneVerified: {
            type: Boolean,
            default: false,
        },

        applicationStatus: {
            type: String,
            enum: ["pending", "approved", "rejected", "deactivated"],
        },

        reviewedAt: {
            type: Date,
        },

        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
        },

        rejectionReason: {
            type: String,
            trim: true,
        },

        isOnline: {
            type: Boolean,
            default: true,
        },
        location: {
            type: {
                type: String,
                enum: ["Point"],
                default: "Point",
            },
            coordinates: {
                type: [Number],
                default: [0, 0],
            },
        },
        role: {
            type: String,
            default: "delivery",
        },

        otp: {
            type: String,
            select: false,
        },

        otpExpiry: {
            type: Date,
            select: false,
        },

        lastLogin: Date,

        /** Last GPS fix from POST /delivery/location (for radius matching). */
        lastLocationAt: {
            type: Date,
        },
    },
    {
        timestamps: true,
        toJSON: { virtuals: true },
        toObject: { virtuals: true }
    }
);

deliverySchema.index({ location: "2dsphere" });
deliverySchema.index({ isOnline: 1, isVerified: 1 });

// Hash password before saving if modified
deliverySchema.pre("save", async function (next) {
    if (!this.isModified("password") || !this.password) return next();
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
});

// Compare password
deliverySchema.methods.comparePassword = async function (enteredPassword) {
    if (!this.password || !enteredPassword) return false;
    return await bcrypt.compare(enteredPassword, this.password);
};

deliverySchema.virtual('id').get(function () {
    return this._id.toHexString();
});

export default mongoose.model("Delivery", deliverySchema);
