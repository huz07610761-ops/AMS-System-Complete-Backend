const express = require("express");
const mongoose = require("mongoose");

const Teacher = require("../models/Teacher");
const Student = require("../models/Student");
const Batch = require("../models/Batch");
const Attendance = require("../models/Attendance");
const Submission = require("../models/Submission");
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { protect, teacherOnly } = require("../middleware/auth");

const router = express.Router();

// Helper Functions
function todayString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function timeString() {
  return new Date().toTimeString().split(" ")[0];
}

function validId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().startsWith(date);
}

// Admin / Public Routes
router.get("/pending", async (req, res) => {
  try {
    const pendingTeachers = await Teacher.find({ status: "pending" });
    res.json(pendingTeachers);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch pending teachers", error: err.message });
  }
});

router.get("/available-batches", async (req, res) => {
  try {
    const allSystemBatches = ["MERN-Batch-1", "Web-Dev-Batch-2", "Python-Batch-1", "UI-UX-Batch"];
    const teachers = await Teacher.find({});
    const assignedBatches = teachers.flatMap(t => t.assignedBatches);
    const availableBatches = allSystemBatches.filter(b => !assignedBatches.includes(b));
    res.json(availableBatches);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch batches", error: err.message });
  }
});

router.put("/:id/assign-batch", async (req, res) => {
  try {
    const { assignedBatches } = req.body;
    const allTeachers = await Teacher.find({ _id: { $ne: req.params.id } });
    const assignedSoFar = allTeachers.flatMap(t => t.assignedBatches);
    
    const conflict = assignedBatches.find(b => assignedSoFar.includes(b));
    if (conflict) {
      return res.status(400).json({ message: `Batch '${conflict}' is already assigned to another instructor!` });
    }

    const teacher = await Teacher.findByIdAndUpdate(
      req.params.id,
      { assignedBatches, status: "active" },
      { new: true }
    );

    if (!teacher) return res.status(404).json({ message: "Teacher not found" });

    res.json({ message: "Teacher approved and batch assigned successfully!", teacher });
  } catch (err) {
    res.status(500).json({ message: "Failed to assign batch", error: err.message });
  }
});

router.post("/register", async (req, res) => {
  try {
    const { name, email, password, expertiseCourse, preferredShift } = req.body;

    let teacher = await Teacher.findOne({ email });
    if (teacher) {
      return res.status(400).json({ message: "Teacher with this email already exists" });
    }

    let assignedBatchesList = [];
    let teacherStatus = "pending";
    let unassignedBatch = null;

    if (expertiseCourse && preferredShift) {
      unassignedBatch = await Batch.findOne({
        course: expertiseCourse,
        shift: preferredShift,
        assignedTeacher: null,
        status: "active"
      });

      if (unassignedBatch) {
        assignedBatchesList = [unassignedBatch.name];
        teacherStatus = "active";
      }
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    teacher = new Teacher({
      name,
      email,
      password: hashedPassword,
      expertiseCourse: expertiseCourse || null,
      preferredShift: preferredShift || null,
      status: teacherStatus, 
      assignedBatches: assignedBatchesList,
    });

    await teacher.save();

    if (unassignedBatch) {
      unassignedBatch.assignedTeacher = teacher._id;
      await unassignedBatch.save();
    }

    res.status(201).json({ 
      message: teacherStatus === "active" 
        ? `Registration successful! Auto-assigned batch: ${assignedBatchesList[0]}` 
        : "Registration successful! Please wait for admin approval and batch assignment.",
      teacher: { id: teacher._id, name: teacher.name, email: teacher.email, status: teacher.status }
    });
  } catch (err) {
    res.status(500).json({ message: "Registration failed", error: err.message });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: "Email and password are required" });
    }

    const teacher = await Teacher.findOne({ email });
    if (!teacher) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ message: "JWT_SECRET is missing in environment variables" });
    }

    const token = jwt.sign(
      {
        id: teacher._id.toString(),
        role: "teacher",
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    return res.status(200).json({
      message: "Teacher login successful",
      token,
      user: {
        id: teacher._id.toString(),
        _id: teacher._id.toString(),
        name: teacher.name,
        email: teacher.email,
        role: "teacher",
      },
    });
  } catch (error) {
    console.error("TEACHER LOGIN ERROR:", error);
    return res.status(500).json({ message: "Teacher login failed" });
  }
});

// Protected Teacher Routes Middleware
router.use(protect, teacherOnly);

async function getTeacher(req) {
  if (!req.user || !req.user.id) {
    throw new Error("Teacher authentication data is missing");
  }

  const teacher = await Teacher.findOne({
    _id: req.user.id,
    status: "active",
  });

  if (!teacher) {
    throw new Error("Teacher not found or inactive");
  }
  
  return teacher;
}

async function getAssignedBatch(req, batchId) {
  if (!validId(batchId)) return null;

  const teacher = await getTeacher(req);
  if (!teacher) return null;

  const assigned = (teacher.assignedBatches || []).some(
    (batch) => String(batch._id) === String(batchId) || String(batch) === String(batchId)
  );
 
  if (!assigned) return null;

  return Batch.findById(batchId);
}

// 1. Teacher Dashboard
router.get("/dashboard", async (req, res) => {
  try {
    const teacher = await getTeacher(req);
    const batchId = await Batch.find({assignedTeacher:teacher._id}) || [];

    

    const batchIds = batchId || [];
    const batchNames = batchIds.map((batch) => batch.name);
    
    const students = await Student.find({
      batch: { $in: batchNames },
      isActive: true,
    }).select("name rollNumber batch");
    
    const date = todayString();
    const studentIds = students.map((student) => student._id);

    
    const records = studentIds.length
      ? await Attendance.find({
          student: studentIds ,
          date,
        })
      : [];
    
        
    const summary = {
      present: records.filter((r) => r.status === "present").length,
      absent: records.filter((r) => r.status === "absent").length,
      late: records.filter((r) => r.status === "late").length,
      leave: records.filter((r) => r.status === "leave").length,
    };

    return res.json({
      teacher: {
        id: teacher._id,
        name: teacher.name,
        email: teacher.email,
        assignBatch: teacher.assignedBatches
      },
      totalBatches: batchIds.length,
      totalStudents: students.length,
      date,
      attendance: summary,
      attendanceMarked: records.length,
      attendancePending: Math.max(students.length - records.length, 0),
    });
  } catch (error) {
    console.error("TEACHER DASHBOARD ERROR:", error);
    return res.status(500).json({ message: "Failed to load teacher dashboard" });
  }
});

// 2. Get Assigned Batches (Bug Fixed)
router.get("/batches", async (req, res) => {
  try {
    const teacher = await getTeacher(req);
    
    const guss = await Batch.findOne({assignedTeacher:teacher._id})
    
    
    const batchIds = guss._id || [];

    const batches = await Batch.find({
      _id: { $in: batchIds },
    }).lean();

    const batchData = await Promise.all(
      batches.map(async (batch) => {
        const totalStudents = await Student.countDocuments({
          batch: batch.name,
          isActive: true,
        });
        
        return {
          ...batch,
          totalStudents,
        };
      })
    );

    return res.json({ batches: batchData });
  } catch (error) {
    console.error("TEACHER BATCHES ERROR:", error);
    return res.status(500).json({ message: "Failed to load batches" });
  }
});

// 3. Get Students in Assigned Batch
router.get("/batches/:batchId/students", async (req, res) => {
  try {
    const batch = await getAssignedBatch(req, req.params.batchId);

    if (!batch) {
      return res.status(403).json({ message: "Batch not found or not assigned to you" });
    }

    const students = await Student.find({
      batch: batch._id,
      isActive: true,
    })
      .select("name rollNumber email phone course batch timing")
      .populate("course", "name")
      .sort({ rollNumber: 1 });

    return res.json({
      batch,
      totalStudents: students.length,
      students,
    });
  } catch (error) {
    console.error("BATCH STUDENTS ERROR:", error);
    return res.status(500).json({ message: "Failed to load students" });
  }
});

// 4. Get Attendance for Assigned Batch and Date
router.get("/attendance", async (req, res) => {
  try {
    const { batchId } = req.query;
    
    const date = req.query.date || todayString();

    if (!batchId || !validId(batchId) || !validDate(date)) {
      return res.status(400).json({ message: "A valid batchId and date are required" });
    }

    const batch = await Batch.findOne({_id:batchId});
    
    
    if (!batch) {
      return res.status(403).json({ message: "Batch not found or not assigned to you" });
    }

    const students = await Student.find({
      batch: batch.name,
      isActive: true,
    }).select("name rollNumber batch");

    const studentIds = students.map((student) => student._id);

    const records = studentIds.length
      ? await Attendance.find({
          student: { $in: studentIds },
          date,
        }).populate("student", "name rollNumber")
      : [];

    const recordMap = new Map(
      records.map((record) => [
        String(record.student._id),
        record,
      ])
    );

    return res.json({
      batch,
      date,
      students: students.map((student) => ({
        ...student.toObject(),
        attendance: recordMap.get(String(student._id)) || null,
      })),
    });
  } catch (error) {
    console.error("GET ATTENDANCE ERROR:", error);
    return res.status(500).json({ message: "Failed to load attendance" });
  }
});

// 5. Mark or Update Attendance for Assigned Batch
router.post("/attendance", async (req, res) => {
  try {
    const { batchId, date, records } = req.body;

    if (
      !batchId ||
      !validId(batchId) ||
      !validDate(date || todayString()) ||
      !Array.isArray(records) ||
      records.length === 0
    ) {
      return res.status(400).json({ message: "Valid batchId, date and attendance records are required" });
    }

    const attendanceDate = date || todayString();

    if (records.length > 500) {
      return res.status(400).json({ message: "Maximum 500 students can be submitted at once" });
    }

    const batch = await Batch.findOne({_id:batchId});
    if (!batch) {
      return res.status(403).json({ message: "Batch not found or not assigned to you" });
    }

    const teacher = await getTeacher(req);
    const studentIds = records.map((record) => record.studentId);

    if (
      studentIds.some((id) => !id || !validId(id)) ||
      new Set(studentIds.map(String)).size !== studentIds.length ||
      records.some(
        (record) => !["present", "absent", "late", "leave"].includes(record.status)
      )
    ) {
      return res.status(400).json({ message: "Invalid or duplicate student IDs or attendance statuses" });
    }

    const students = await Student.find({
      _id: { $in: studentIds },
      batch: batch.name,
      isActive: true,
    }).select("_id");

    if (students.length !== records.length) {
      return res.status(400).json({ message: "One or more students are inactive or not in your batch" });
    }

    const operations = records.map((record) => ({
      updateOne: {
        filter: {
          student: record.studentId,
          date: attendanceDate,
        },
        update: {
          $set: { status: record.status },
          $setOnInsert: {
            student: record.studentId,
            date: attendanceDate,
            time: timeString(),
            scannedBy: teacher._id,
          },
        },
        upsert: true,
      },
    }));

    await Attendance.bulkWrite(operations, { ordered: true });

    const savedRecords = await Attendance.find({
      student: { $in: studentIds },
      date: attendanceDate,
    }).populate("student", "name rollNumber");

    return res.json({
      message: "Attendance saved successfully",
      date: attendanceDate,
      batchId,
      count: savedRecords.length,
      records: savedRecords,
    });
  } catch (error) {
    console.error("MARK TEACHER ATTENDANCE ERROR:", error);
    if (error.code === 11000) {
      return res.status(409).json({ message: "Attendance conflict. Reload the attendance and try again." });
    }
    return res.status(500).json({ message: "Failed to save attendance" });
  }
});

// 6. Attendance History and Filters
router.get("/history", async (req, res) => {
  try {
    
    const { batchId, studentId, date, month } = req.query;
    
    if (date && !validDate(date)) {
      return res.status(400).json({ message: "Invalid date format. Use YYYY-MM-DD" });
    }

    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ message: "Invalid month format. Use YYYY-MM" });
    }

    // Get logged-in teacher safely
    const teacher = await getTeacher(req);
    
    // Ensure assignedBatches is strictly an array
    let teacherBatchIds = []
    if(batchId){
      teacherBatchIds = await Batch.find({name:batchId})
      
    }
    // If teacher has no batches assigned at all, return empty history immediately
    if (teacherBatchIds.length === 0 && !batchId) {
      return res.json({ count: 0, records: [] });
    }

    let studentQuery = {};
    let query = {};

    // Handle Batch Filtering & Authorization
    if (batchId) {
      // if (!validId(batchId)) {
      //   return res.status(400).json({ message: "Invalid batchId" });
      // }

      // Check if batch is assigned to this teacher
      const isAssigned = teacherBatchIds.some((b) => String(b.name || b) === String(batchId));
      if (!isAssigned) {
        return res.status(403).json({ message: "Batch not assigned to you" });
      }

      studentQuery.batch = batchId;
    } else {
      // Safe $in array enforcement
      studentQuery.batch = { $in: teacherBatchIds };
    }

    // Handle Student Filtering
    if (studentId) {
      if (!validId(studentId)) {
        return res.status(400).json({ message: "Invalid studentId" });
      }
      studentQuery._id = studentId;
    }

    // Fetch students safely
    const students = await Student.find(studentQuery).select("_id");
    const studentIds = students.map((student) => student._id);

    // If no students found, return empty records instead of triggering $in error
    if (studentIds.length === 0) {
      return res.json({ count: 0, records: [] });
    }

    query.student = { $in: studentIds };

    // Handle Date Filtering
    if (date) {
      query.date = date;
    }

    // Handle Month Filtering
    if (month) {
      query.date = {
        $gte: `${month}-01`,
        $lte: `${month}-31`,
      };
    }

    // Fetch Attendance Records
    const records = await Attendance.find(query)
      .populate("student", "name rollNumber batch")
      .sort({ date: -1, time: -1 })
      .limit(500);

    return res.json({ count: records.length, records });

  } catch (error) {
    console.error("ATTENDANCE HISTORY ERROR:", error);
    return res.status(500).json({ message: "Failed to load attendance history", error: error.message });
  }
});

// 7. Student-wise Attendance Report
router.get("/reports/:studentId", async (req, res) => {
  try {
    const { studentId } = req.params;
    const { month } = req.query;

    if (!validId(studentId)) {
      return res.status(400).json({ message: "Invalid student ID" });
    }

    const teacher = await getTeacher(req);
    
    const batchIds = await Batch.find({assignedTeacher:teacher._id}) || [];
    const allBatchNames = batchIds.map(batch => batch.name);
    const student = await Student.findOne({
      _id: studentId,
      batch: allBatchNames[0],
    }).select("name rollNumber batch");
    
    if (!student) {
      return res.status(403).json({ message: "Student is not in your assigned batches" });
    }

    const query = { student: student._id };

    if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ message: "Invalid month format. Use YYYY-MM" });
      }

      query.date = {
        $gte: `${month}-01`,
        $lte: `${month}-31`,
      };
    }

    const records = await Attendance.find(query).sort({ date: -1 });

    const summary = {
      present: records.filter((r) => r.status === "present").length,
      late: records.filter((r) => r.status === "late").length,
      absent: records.filter((r) => r.status === "absent").length,
      leave: records.filter((r) => r.status === "leave").length,
    };

    const countedDays = summary.present + summary.late + summary.absent;
    const attendancePercentage = countedDays
      ? Math.round(((summary.present + summary.late) / countedDays) * 100)
      : 0;

    return res.json({
      student,
      month: month || null,
      summary,
      totalRecords: records.length,
      attendancePercentage,
      records,
    });
  } catch (error) {
    console.error("STUDENT ATTENDANCE REPORT ERROR:", error);
    return res.status(500).json({ message: "Failed to generate student report" });
  }
});

// Get Assigned Students for Teacher
router.get("/my-students/:teacherId", async (req, res) => {
  try {
    const { teacherId } = req.params;
    if (teacherId === "sample_teacher_id" || !validId(teacherId)) {
      return res.status(400).json({ message: "Invalid or missing teacher ID. Please login again." });
    }

    const teacher = await Teacher.findById(teacherId);
    if (!teacher) return res.status(404).json({ message: "Teacher not found" });

    const students = await Student.find({ batch: { $in: teacher.assignedBatches } });
    res.json(students);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch students", error: err.message });
  }
});

// Grade / Update Submission Status
router.put("/submissions/:subId/grade", async (req, res) => {
  try {
    const { status, feedback } = req.body;
    const submission = await Submission.findByIdAndUpdate(
      req.params.subId,
      { status, feedback },
      { new: true }
    );
    if (!submission) return res.status(404).json({ message: "Submission not found" });
    
    res.json({ message: "Submission status updated successfully", submission });
  } catch (err) {
    res.status(500).json({ message: "Failed to update submission", error: err.message });
  }
});

module.exports = router;