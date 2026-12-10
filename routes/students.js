const express = require("express");
const bcrypt = require("bcryptjs");
const QRCode = require("qrcode");
const { randomUUID } = require("crypto");
const Student = require("../models/Student");
const Attendance = require("../models/Attendance");
const Batch = require("../models/Batch"); // Batch model import kiya gaya hai
const { protect, adminOnly } = require("../middleware/auth");
const Course = require("../models/Course"); // Course model ko import karein
const router = express.Router();

// @route   POST /api/students   (Student creation with Auto-Batch Allocation & QR)
router.post("/", async (req, res) => {
  try {
    const { name, email, password, phone,photo, course, shift, nic, address } = req.body;

    if (!name || !email || !password || !course || !shift) {
      return res.status(400).json({ 
        message: "Name, email, password, course, and shift are required" 
      });
    }

    // 1. Course ka naam hasil karein taake short prefix bana sakein (e.g., "WEB" from "Web Development")
    const courseDoc = await Course.findById(course);
    const courseName = courseDoc ? courseDoc.name : "COURSE";
    const prefix = courseName.replace(/[^a-zA-Z]/g, "").toUpperCase().substring(0, 3);

    // 2. Is course ke total students count karke sequence number banayein (e.g., WEB-1, WEB-2)
    const existingCount = await Student.countDocuments({ course });
    const rollNumber = `${prefix}-${existingCount + 1}`;

    // 3. Check if email, NIC or generated rollNumber already exists
    const existing = await Student.findOne({ $or: [{ email }, { rollNumber }, { nic }] });
    if (existing) {
      return res.status(400).json({ message: "Student with this email, NIC or roll number already exists" });
    }

    // --- AUTOMATED BATCH ALLOCATION LOGIC ---
    let targetBatch = await Batch.findOne({
      course: courseName,
      shift,
      status: "active",
      $expr: {$lt: ["$currentStudentsCount", "$maxCapacity"] },
    });

    if (!targetBatch) {
      const existingBatchCount = await Batch.countDocuments({ course: courseName, shift });
      const formattedCourseName = courseName.replace(/\s+/g, "-");
      const newBatchName = `${formattedCourseName}-${shift}-Batch-${existingBatchCount + 1}`;

      targetBatch = new Batch({
        name: newBatchName,
        course: courseName,
        shift,
        currentStudentsCount: 0,
        maxCapacity: 30,
        status: "active",
      });

      await targetBatch.save();
    }

    targetBatch.currentStudentsCount += 1;
    if (targetBatch.currentStudentsCount >= targetBatch.maxCapacity) {
      targetBatch.status = "full";
    }
    await targetBatch.save();

    // --- QR CODE GENERATION ---
    const qrCode = randomUUID();
    const qrImage = await QRCode.toDataURL(qrCode, { width: 300, margin: 2 });

    const hashedPassword = await bcrypt.hash(password, 10);

    // 4. Save Student with Sequential Roll Number & Auto Batch
    const student = await Student.create({
      name,
      email: email.toLowerCase(),
      password: hashedPassword,
      rollNumber, // Automatically generated sequential roll number
      phone,
      photo,
      nic,
      address,
      course,
      shift,
      batch: targetBatch.name,
      qrCode,
      qrImage,
    });

    res.status(201).json({
      message: `Registration successful! Roll No: ${rollNumber}, Assigned Batch: ${targetBatch.name}`,
      student: { ...student.toObject(), password: undefined },
    });
  } catch (err) {
    console.error("Student Registration Error:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// @route   GET /api/students   (admin: list all students)
router.get("/", protect, adminOnly, async (req, res) => {
  try {
    const students = await Student.find().populate("course").select("-password").sort({ createdAt: -1 });
    res.json(students);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// @route   GET /api/students/:id   (admin: single student detail)
router.get("/:id", protect, adminOnly, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id).populate("course").select("-password");
    if (!student) return res.status(404).json({ message: "Student not found" });
    res.json(student);
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// @route   PUT /api/students/:id   (admin: update student info)
router.put("/:id", protect, adminOnly, async (req, res) => {
  try {
    const { name, phone, course, shift, batch, feeStatus, isActive } = req.body;
    const student = await Student.findByIdAndUpdate(
      req.params.id,
      { name, phone, course, shift, batch, feeStatus, isActive },
      { new: true }
    ).select("-password");
    if (!student) return res.status(404).json({ message: "Student not found" });
    res.json(student);
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// @route   DELETE /api/students/:id   (admin: remove student)
router.delete("/:id", protect, adminOnly, async (req, res) => {
  try {
    const student = await Student.findByIdAndDelete(req.params.id);
    if (!student) return res.status(404).json({ message: "Student not found" });
    await Attendance.deleteMany({ student: student._id });
    res.json({ message: "Student deleted successfully" });
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// @route   POST /api/students/:id/regenerate-qr   (admin: issue a fresh QR if lost/compromised)
router.post("/:id/regenerate-qr", protect, adminOnly, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id);
    if (!student) return res.status(404).json({ message: "Student not found" });

    const qrCode = randomUUID();
    const qrImage = await QRCode.toDataURL(qrCode, { width: 300, margin: 2 });

    student.qrCode = qrCode;
    student.qrImage = qrImage;
    await student.save();

    res.json({ message: "QR code regenerated", qrImage });
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// PUT: Update student monthly fee status
router.put("/:id/fee", async (req, res) => {
  try {
    const { month, status } = req.body;
    const student = await Student.findById(req.params.id);

    if (!student) {
      return res.status(404).json({ message: "Student nahi mila" });
    }

    if (!student.feeHistory) {
      student.feeHistory = [];
    }

    const historyIndex = student.feeHistory.findIndex((h) => h.month === month);

    if (historyIndex > -1) {
      student.feeHistory[historyIndex].status = status;
      if (status === "paid") {
        student.feeHistory[historyIndex].paidDate = new Date();
      }
    } else {
      student.feeHistory.push({
        month,
        status,
        paidDate: status === "paid" ? new Date() : undefined,
      });
    }

    student.feeStatus = status;

    await student.save();
    res.json({ message: "Monthly fee status updated successfully", student });
  } catch (err) {
    console.error("Fee Update Error:", err);
    res.status(500).json({ message: "Fee status update karne mein error aaya" });
  }
});

module.exports = router;