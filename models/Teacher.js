const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const teacherSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: true,
      select: false,
    },

    phone: {
      type: String,
      default: "",
    },

    // Teacher ka status (active, pending, waghera)
    status: {
      type: String,
      default: "pending",
      enum: ["pending", "active", "suspended"],
    },

    // Admin teacher ko jo batches assign karega
    assignedBatches: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Batch",
      },
    ],

    assignedCourses: {
      type: Array,
      default: [],
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    role: {
      type: String,
      default: "teacher",
      enum: ["teacher"],
    },
  },
  {
    timestamps: true,
  }
);

// Password ko database mein hash karke save karein
teacherSchema.pre("save", async function () {
  if (!this.isModified("password")) return;

  this.password = await bcrypt.hash(this.password, 10);
});

// Login ke waqt password verify karne ke liye
teacherSchema.methods.comparePassword = async function (password) {
  return bcrypt.compare(password, this.password);
};

module.exports = mongoose.model("Teacher", teacherSchema);