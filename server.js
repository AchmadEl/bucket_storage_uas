const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { put, list, del } = require("@vercel/blob");

const app = express();
const PORT = process.env.PORT || 3000;
const USE_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const BASE_STORAGE = path.join(__dirname, "storage");

if (!USE_BLOB && !fs.existsSync(BASE_STORAGE)) {
  fs.mkdirSync(BASE_STORAGE, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const ALLOWED_EXTENSIONS = [".pdf", ".docx", ".xlsx", ".jpg", ".jpeg"];

function safeResolve(baseDir, targetPath = "") {
  const cleaned = String(targetPath || "").replace(/^[/\\]+/, "");
  const resolved = path.resolve(baseDir, cleaned);
  if (!resolved.startsWith(path.resolve(baseDir))) {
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

async function listAllBlobs(prefix = "") {
  const all = [];
  let cursor;
  do {
    const res = await list({ prefix, cursor });
    all.push(...res.blobs);
    cursor = res.hasMore ? res.cursor : undefined;
  } while (cursor);
  return all;
}

const diskStorage = multer.diskStorage({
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
  storage: USE_BLOB ? multer.memoryStorage() : diskStorage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(new Error("Format file wajib PDF, DOCX, XLSX, atau JPG."));
    }
    cb(null, true);
  }
});

app.get("/api/stats", async (req, res) => {
  try {
    if (USE_BLOB) {
      const blobs = await listAllBlobs();
      const bucketMap = new Map();
      let totalObjects = 0;
      let totalSizeBytes = 0;

      for (const blob of blobs) {
        const parts = blob.pathname.split("/");
        const bucketName = parts[0];
        if (!bucketName) continue;

        if (!bucketMap.has(bucketName)) {
          bucketMap.set(bucketName, {
            name: bucketName,
            objectCount: 0,
            sizeBytes: 0,
            createdAt: blob.uploadedAt
          });
        }

        const isKeep = parts[parts.length - 1] === ".keep";
        if (!isKeep && parts.length >= 2) {
          const entry = bucketMap.get(bucketName);
          entry.objectCount += 1;
          entry.sizeBytes += blob.size;
          totalObjects += 1;
          totalSizeBytes += blob.size;
        }
      }

      const buckets = Array.from(bucketMap.values());
      return res.json({
        totalBuckets: buckets.length,
        totalObjects,
        totalSizeBytes,
        buckets
      });
    }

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

app.post("/api/buckets", async (req, res) => {
  try {
    const rawName = String(req.body.name || "").trim().toLowerCase();
    if (!/^[a-z0-9-]{3,50}$/.test(rawName)) {
      return res.status(400).json({
        error: "Nama bucket hanya boleh huruf kecil, angka, dan tanda hubung (3 sampai 50 karakter)."
      });
    }

    if (USE_BLOB) {
      const existing = await listAllBlobs(`${rawName}/`);
      if (existing.length > 0) {
        return res.status(409).json({ error: "Nama bucket sudah digunakan." });
      }
      await put(`${rawName}/.keep`, "keep", {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true
      });
      return res.status(201).json({ message: "Bucket berhasil dibuat.", name: rawName });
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

app.delete("/api/buckets/:bucket", async (req, res) => {
  try {
    const bucketName = req.params.bucket;

    if (USE_BLOB) {
      const existing = await listAllBlobs(`${bucketName}/`);
      if (existing.length === 0) {
        return res.status(404).json({ error: "Bucket tidak ditemukan." });
      }
      await del(existing.map((b) => b.url));
      return res.json({ message: "Bucket berhasil dihapus." });
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
    if (!fs.existsSync(bucketPath)) {
      return res.status(404).json({ error: "Bucket tidak ditemukan." });
    }
    fs.rmSync(bucketPath, { recursive: true, force: true });
    res.json({ message: "Bucket berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/buckets/:bucket/items", async (req, res) => {
  try {
    const bucketName = req.params.bucket;
    const currentFolder = String(req.query.folder || "").replace(/^\/+|\/+$/g, "");

    if (USE_BLOB) {
      const bucketBlobs = await listAllBlobs(`${bucketName}/`);
      if (bucketBlobs.length === 0) {
        return res.status(404).json({ error: "Bucket tidak ditemukan." });
      }

      const prefix = currentFolder ? `${bucketName}/${currentFolder}/` : `${bucketName}/`;
      const folderMap = new Map();
      const files = [];

      for (const blob of bucketBlobs) {
        if (!blob.pathname.startsWith(prefix)) continue;
        const remainder = blob.pathname.slice(prefix.length);
        if (!remainder) continue;

        const segments = remainder.split("/");
        if (segments.length === 1) {
          if (segments[0] === ".keep") continue;
          files.push({
            name: segments[0],
            path: currentFolder ? `${currentFolder}/${segments[0]}` : segments[0],
            sizeBytes: blob.size,
            extension: path.extname(segments[0]).toLowerCase().replace(".", "").toUpperCase(),
            uploadedAt: blob.uploadedAt
          });
        } else {
          const folderName = segments[0];
          const folderRelPath = currentFolder ? `${currentFolder}/${folderName}` : folderName;
          if (!folderMap.has(folderName)) {
            folderMap.set(folderName, {
              name: folderName,
              path: folderRelPath,
              objectCount: 0
            });
          }
          if (segments[segments.length - 1] !== ".keep") {
            folderMap.get(folderName).objectCount += 1;
          }
        }
      }

      return res.json({
        folders: Array.from(folderMap.values()),
        files
      });
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
    if (!fs.existsSync(bucketPath)) {
      return res.status(404).json({ error: "Bucket tidak ditemukan." });
    }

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

app.post("/api/buckets/:bucket/folders", async (req, res) => {
  try {
    const bucketName = req.params.bucket;
    const parentFolder = String(req.body.parentFolder || "").replace(/^\/+|\/+$/g, "");
    const folderName = String(req.body.folderName || "").trim();

    if (!/^[a-zA-Z0-9_\-\s]{1,60}$/.test(folderName)) {
      return res.status(400).json({
        error: "Nama folder hanya boleh berisi huruf, angka, spasi, garis bawah, atau tanda hubung."
      });
    }

    if (USE_BLOB) {
      const relPath = parentFolder ? `${parentFolder}/${folderName}` : folderName;
      const fullPrefix = `${bucketName}/${relPath}/`;
      const existing = await listAllBlobs(fullPrefix);
      if (existing.length > 0) {
        return res.status(409).json({ error: "Folder sudah ada di lokasi ini." });
      }
      await put(`${fullPrefix}.keep`, "keep", {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true
      });
      return res.status(201).json({ message: "Folder berhasil dibuat." });
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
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

app.delete("/api/buckets/:bucket/folders", async (req, res) => {
  try {
    const bucketName = req.params.bucket;
    const folderPath = String(req.body.folderPath || "").replace(/^\/+|\/+$/g, "");

    if (!folderPath) {
      return res.status(400).json({ error: "Folder tidak valid." });
    }

    if (USE_BLOB) {
      const existing = await listAllBlobs(`${bucketName}/${folderPath}/`);
      if (existing.length === 0) {
        return res.status(404).json({ error: "Folder tidak ditemukan." });
      }
      await del(existing.map((b) => b.url));
      return res.json({ message: "Folder berhasil dihapus." });
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
    const targetFolder = safeResolve(bucketPath, folderPath);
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
  upload.array("files", 20)(req, res, async (err) => {
    try {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ error: "Belum ada file yang dipilih." });
      }

      if (USE_BLOB) {
        const bucketName = req.params.bucket;
        const folderClean = String(req.query.folder || "").replace(/^\/+|\/+$/g, "");
        const uploadedNames = [];

        for (const file of req.files) {
          const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9._\-\s]/g, "_");
          const fullKey = folderClean
            ? `${bucketName}/${folderClean}/${sanitizedName}`
            : `${bucketName}/${sanitizedName}`;

          await put(fullKey, file.buffer, {
            access: "public",
            addRandomSuffix: false,
            allowOverwrite: true
          });
          uploadedNames.push(sanitizedName);
        }

        return res.status(201).json({
          message: `${uploadedNames.length} file berhasil diunggah.`,
          uploaded: uploadedNames
        });
      }

      res.status(201).json({
        message: `${req.files.length} file berhasil diunggah.`,
        uploaded: req.files.map((f) => f.filename)
      });
    } catch (uploadErr) {
      res.status(500).json({ error: uploadErr.message });
    }
  });
});

app.delete("/api/buckets/:bucket/files", async (req, res) => {
  try {
    const bucketName = req.params.bucket;
    const filePath = String(req.body.filePath || "").replace(/^\/+|\/+$/g, "");

    if (USE_BLOB) {
      const fullKey = `${bucketName}/${filePath}`;
      const existing = await listAllBlobs(fullKey);
      const exact = existing.find((b) => b.pathname === fullKey);
      if (!exact) {
        return res.status(404).json({ error: "File tidak ditemukan." });
      }
      await del(exact.url);
      return res.json({ message: "File berhasil dihapus." });
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
    const targetFile = safeResolve(bucketPath, filePath);
    if (!fs.existsSync(targetFile)) {
      return res.status(404).json({ error: "File tidak ditemukan." });
    }
    fs.unlinkSync(targetFile);
    res.json({ message: "File berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/buckets/:bucket/download", async (req, res) => {
  try {
    const bucketName = req.params.bucket;
    const filePath = String(req.query.filePath || "").replace(/^\/+|\/+$/g, "");

    if (USE_BLOB) {
      const fullKey = `${bucketName}/${filePath}`;
      const existing = await listAllBlobs(fullKey);
      const exact = existing.find((b) => b.pathname === fullKey);
      if (!exact) {
        return res.status(404).json({ error: "File tidak ditemukan." });
      }
      return res.redirect(exact.url);
    }

    const bucketPath = safeResolve(BASE_STORAGE, bucketName);
    const targetFile = safeResolve(bucketPath, filePath);
    if (!fs.existsSync(targetFile)) {
      return res.status(404).json({ error: "File tidak ditemukan." });
    }
    res.download(targetFile);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/search", async (req, res) => {
  try {
    const keyword = String(req.query.q || "").trim().toLowerCase();
    if (!keyword) {
      return res.json({ results: [] });
    }

    if (USE_BLOB) {
      const blobs = await listAllBlobs();
      const results = [];

      for (const blob of blobs) {
        const parts = blob.pathname.split("/");
        if (parts.length < 2) continue;

        const fileName = parts[parts.length - 1];
        if (fileName === ".keep") continue;

        if (fileName.toLowerCase().includes(keyword)) {
          const bucketName = parts[0];
          const relPath = parts.slice(1).join("/");
          const folderName = parts.length > 2 ? parts.slice(1, -1).join("/") : "/";

          results.push({
            bucket: bucketName,
            folder: folderName,
            filePath: relPath,
            name: fileName,
            sizeBytes: blob.size,
            extension: path.extname(fileName).toLowerCase().replace(".", "").toUpperCase(),
            uploadedAt: blob.uploadedAt
          });
        }
      }

      return res.json({ results });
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
