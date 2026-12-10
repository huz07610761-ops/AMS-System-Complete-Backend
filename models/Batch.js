const mongoose = require("mongoose");

const batchSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true }, // e.g., MERN-Morning-Batch-1
  course: { type: String, required: true }, // e.g., MERN Stack
  shift: { type: String, enum: ["Morning", "Evening"], required: true },
  maxCapacity: { type: Number, default: 30 },
  currentStudentsCount: { type: Number, default: 0 },
  assignedTeacher: { type: mongoose.Schema.Types.ObjectId, ref: "Teacher", default: null },
  status: { type: String, enum: ["active", "full", "completed"], default: "active" }
});

module.exports = mongoose.model("Batch", batchSchema);