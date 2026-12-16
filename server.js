const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const os = require("os");

const app = express();
const PORT = process.env.PORT || 3000;

const BASE_STORAGE = process.env.VERCEL
  ? path.join(os.tmpdir(), "cloud_buckets")
  : path.join(__dirname, "storage");

if (!fs.existsSync(BASE_STORAGE)) {
  fs.mkdirSync(BASE_STORAGE, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const ALLOWED_EXTENSIONS = [".pdf", ".docx", ".xlsx", ".jpg", ".jpeg"];

function safeResolve(baseDir, targetPath = "") {
  const cleaned = String(targetPath || "").replace(/^[/\\]+/, "");
  const resolved = path.resolve(baseDir, cleaned);
  const baseResolved = path.resolve(baseDir);
  if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) {
    throw new Error("Akses direktori ditolak.");
  }
  return resolved;
}

function getDirectoryStats(dirPath) {
  let objectCount = 0;
  let sizeBytes = 0;

  if (!fs.existsSync(dirPath)) {
    return { objectCount, sizeBytes };
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const subStats = getDirectoryStats(fullPath);
      objectCount += subStats.objectCount;
      sizeBytes += subStats.sizeBytes;
    } else if (entry.isFile()) {
      const stat = fs.statSync(fullPath);
      objectCount += 1;
      sizeBytes += stat.size;
    }
  }
  return { objectCount, sizeBytes };
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const bucketDir = safeResolve(BASE_STORAGE, req.params.bucket);
      const targetFolder = safeResolve(bucketDir, req.query.folder || "");
      if (!fs.existsSync(targetFolder)) {
        fs.mkdirSync(targetFolder, { recursive: true });
      }
      cb(null, targetFolder);
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9._\-\s]/g, "_");
    cb(null, sanitizedName);
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(new Error("Format file wajib PDF, DOCX, XLSX, atau JPG."));
    }
    cb(null, true);
  }
});

app.get("/api/stats", (req, res) => {
  try {
    const entries = fs.readdirSync(BASE_STORAGE, { withFileTypes: true });
    let totalObjects = 0;
    let totalSizeBytes = 0;

    const buckets = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const bucketPath = path.join(BASE_STORAGE, entry.name);
        const stat = fs.statSync(bucketPath);
        const metrics = getDirectoryStats(bucketPath);
        totalObjects += metrics.objectCount;
        totalSizeBytes += metrics.sizeBytes;

        return {
          name: entry.name,
          objectCount: metrics.objectCount,
          sizeBytes: metrics.sizeBytes,
          createdAt: stat.birthtime
        };
      });

    res.json({
      totalBuckets: buckets.length,
      totalObjects,
      totalSizeBytes,
      buckets
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/buckets", (req, res) => {
  try {
    const rawName = String(req.body.name || "").trim().toLowerCase();
    if (!/^[a-z0-9-]{3,50}$/.test(rawName)) {
      return res.status(400).json({
        error: "Nama bucket hanya boleh huruf kecil, angka, dan tanda hubung (3 sampai 50 karakter)."
      });
    }

    const bucketPath = safeResolve(BASE_STORAGE, rawName);
    if (fs.existsSync(bucketPath)) {
      return res.status(409).json({ error: "Nama bucket sudah digunakan." });
    }

    fs.mkdirSync(bucketPath, { recursive: true });
    res.status(201).json({ message: "Bucket berhasil dibuat.", name: rawName });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/buckets/:bucket", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    if (!fs.existsSync(bucketPath)) {
      return res.status(404).json({ error: "Bucket tidak ditemukan." });
    }
    fs.rmSync(bucketPath, { recursive: true, force: true });
    res.json({ message: "Bucket berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/buckets/:bucket/items", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    if (!fs.existsSync(bucketPath)) {
      return res.status(404).json({ error: "Bucket tidak ditemukan." });
    }

    const currentFolder = String(req.query.folder || "");
    const targetPath = safeResolve(bucketPath, currentFolder);
    if (!fs.existsSync(targetPath)) {
      return res.status(404).json({ error: "Folder tidak ditemukan." });
    }

    const entries = fs.readdirSync(targetPath, { withFileTypes: true });
    const folders = [];
    const files = [];

    for (const entry of entries) {
      const fullPath = path.join(targetPath, entry.name);
      const relPath = currentFolder ? `${currentFolder}/${entry.name}` : entry.name;
      const stat = fs.statSync(fullPath);

      if (entry.isDirectory()) {
        const subMetrics = getDirectoryStats(fullPath);
        folders.push({
          name: entry.name,
          path: relPath,
          objectCount: subMetrics.objectCount
        });
      } else if (entry.isFile()) {
        files.push({
          name: entry.name,
          path: relPath,
          sizeBytes: stat.size,
          extension: path.extname(entry.name).toLowerCase().replace(".", "").toUpperCase(),
          uploadedAt: stat.mtime
        });
      }
    }

    res.json({ folders, files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/buckets/:bucket/folders", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    const parentFolder = String(req.body.parentFolder || "");
    const folderName = String(req.body.folderName || "").trim();

    if (!/^[a-zA-Z0-9_\-\s]{1,60}$/.test(folderName)) {
      return res.status(400).json({
        error: "Nama folder hanya boleh berisi huruf, angka, spasi, garis bawah, atau tanda hubung."
      });
    }

    const parentPath = safeResolve(bucketPath, parentFolder);
    const newFolderPath = safeResolve(parentPath, folderName);

    if (fs.existsSync(newFolderPath)) {
      return res.status(409).json({ error: "Folder sudah ada di lokasi ini." });
    }

    fs.mkdirSync(newFolderPath, { recursive: true });
    res.status(201).json({ message: "Folder berhasil dibuat." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/buckets/:bucket/folders", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    const targetFolder = safeResolve(bucketPath, req.body.folderPath || "");
    if (!fs.existsSync(targetFolder) || targetFolder === bucketPath) {
      return res.status(400).json({ error: "Folder tidak valid." });
    }
    fs.rmSync(targetFolder, { recursive: true, force: true });
    res.json({ message: "Folder berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/buckets/:bucket/upload", (req, res) => {
  upload.array("files", 20)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: "Belum ada file yang dipilih." });
    }
    res.status(201).json({
      message: `${req.files.length} file berhasil diunggah.`,
      uploaded: req.files.map((f) => f.filename)
    });
  });
});

app.delete("/api/buckets/:bucket/files", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    const targetFile = safeResolve(bucketPath, req.body.filePath || "");
    if (!fs.existsSync(targetFile)) {
      return res.status(404).json({ error: "File tidak ditemukan." });
    }
    fs.unlinkSync(targetFile);
    res.json({ message: "File berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/buckets/:bucket/download", (req, res) => {
  try {
    const bucketPath = safeResolve(BASE_STORAGE, req.params.bucket);
    const targetFile = safeResolve(bucketPath, req.query.filePath || "");
    if (!fs.existsSync(targetFile)) {
      return res.status(404).json({ error: "File tidak ditemukan." });
    }
    res.download(targetFile);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/search", (req, res) => {
  try {
    const keyword = String(req.query.q || "").trim().toLowerCase();
    if (!keyword) {
      return res.json({ results: [] });
    }

    const results = [];
    const buckets = fs.readdirSync(BASE_STORAGE, { withFileTypes: true }).filter((d) => d.isDirectory());

    function scanFolder(bucketName, currentRelPath) {
      const fullDir = safeResolve(path.join(BASE_STORAGE, bucketName), currentRelPath);
      const entries = fs.readdirSync(fullDir, { withFileTypes: true });

      for (const entry of entries) {
        const relPath = currentRelPath ? `${currentRelPath}/${entry.name}` : entry.name;
        const fullItemPath = path.join(fullDir, entry.name);

        if (entry.isDirectory()) {
          scanFolder(bucketName, relPath);
        } else if (entry.isFile() && entry.name.toLowerCase().includes(keyword)) {
          const stat = fs.statSync(fullItemPath);
          results.push({
            bucket: bucketName,
            folder: currentRelPath || "/",
            filePath: relPath,
            name: entry.name,
            sizeBytes: stat.size,
            extension: path.extname(entry.name).toLowerCase().replace(".", "").toUpperCase(),
            uploadedAt: stat.mtime
          });
        }
      }
    }

    for (const b of buckets) {
      scanFolder(b.name, "");
    }

    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server Cloud Bucket Storage berjalan di http://localhost:${PORT}`);
  });
}

module.exports = app;
