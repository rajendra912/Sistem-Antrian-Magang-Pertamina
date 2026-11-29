const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const cors = require("cors");
const sqlite3 = require("sqlite3").verbose();
const XLSX = require("xlsx");

const app = express();
app.use(cors());
app.use(express.static(path.join(__dirname, "client/build")));

// --- DATABASE ---
// File database akan otomatis dibuat jika belum ada
const db = new sqlite3.Database("./data_logistik.db");

// Schema Tabel Data
db.run(`
  CREATE TABLE IF NOT EXISTS riwayat (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tanker TEXT,
    waktu_masuk TEXT,
    waktu_selesai TEXT,
    tanggal TEXT
  )
`);

app.get(/.*/, (req, res) => {
  if (req.path.startsWith("/api")) return req.next();
  res.sendFile("index.html", { root: path.join(__dirname, "client/build") });
});

const server = http.createServer(app);
const io = new Server(server);

// Variabel Penyimpanan Sementara (RAM)
let antrian = [];
let selesaiBuffer = [];
let terlewati = [];

const broadcast = () => {
  // Ambil data riwayat terakhir untuk ditampilkan di Admin
  db.all("SELECT * FROM riwayat ORDER BY id DESC LIMIT 50", (err, rows) => {
    const riwayatFormatted = rows
      ? rows.map((r) => ({
          tanker: r.tanker,
          waktu: r.waktu_selesai,
        }))
      : [];

    // Kirim update ke semua client
    io.emit("update_full", {
      antrian,
      selesaiBuffer,
      riwayat: riwayatFormatted,
      terlewati,
    });
  });
};

io.on("connection", (socket) => {
  broadcast();

  // 1. INPUT ANTRIAN
  socket.on("tambah_antrian", (data) => {
    // Simpan timestamp saat masuk untuk sorting restore nanti
    data.timestampMasuk = new Date().toISOString();
    antrian.push(data);
    broadcast();
  });

  // 2. TANDAI SELESAI (GATE OUT)
  socket.on("tandai_selesai", (index) => {
    if (antrian[index]) {
      const item = antrian[index];
      antrian.splice(index, 1);

      const now = new Date();
      const jamStr = now.toLocaleTimeString("id-ID");
      const tglStr = now.toISOString().split("T")[0];

      // Masukkan ke Buffer Merah (Tampil 10 detik di Display)
      const itemMerah = { ...item, waktu: jamStr };
      selesaiBuffer.unshift(itemMerah);

      // Simpan Permanen di Database
      const stmt = db.prepare(
        "INSERT INTO riwayat (tanker, waktu_masuk, waktu_selesai, tanggal) VALUES (?, ?, ?, ?)",
      );
      stmt.run(item.tanker, item.timestampMasuk, jamStr, tglStr);
      stmt.finalize();

      broadcast();

      // Hapus dari buffer merah setelah 10 detik
      setTimeout(() => {
        selesaiBuffer = selesaiBuffer.filter((x) => x !== itemMerah);
        broadcast();
      }, 10000);
    }
  });

  // 3. SKIP ANTRIAN
  socket.on("skip_antrian", (index) => {
    if (antrian[index]) {
      const item = antrian[index];
      antrian.splice(index, 1);
      terlewati.unshift({
        ...item,
        waktuSkip: new Date().toLocaleTimeString("id-ID"),
      });
      broadcast();
    }
  });

  // 4. RESTORE ANTRIAN
  socket.on("restore_antrian", (index) => {
    if (terlewati[index]) {
      const item = terlewati[index];
      terlewati.splice(index, 1);

      antrian.push(item);
      // Kembalikan ke posisi asli berdasarkan waktu kedatangan awal
      antrian.sort((a, b) => {
        return new Date(a.timestampMasuk) - new Date(b.timestampMasuk);
      });

      broadcast();
    }
  });

  // 5. HAPUS ANTRIAN
  socket.on("hapus_antrian", (index) => {
    if (antrian[index]) {
      antrian.splice(index, 1);
      broadcast();
    }
  });

  // 6. AUDIO MANUAL
  socket.on("panggil_manual", (text) => {
    io.emit("trigger_audio", text); // Broadcast perintah suara ke Display
  });

  // 7. RESET SYSTEM
  socket.on("reset_system", () => {
    antrian = [];
    selesaiBuffer = [];
    terlewati = [];
    broadcast();
  });
});

// --- API DOWNLOAD EXCEL ---
app.get("/api/download-excel", (req, res) => {
  const { periode, bulan, tahun } = req.query;

  let sql = "SELECT * FROM riwayat ORDER BY id ASC";
  let params = [];

  if (periode === "bulanan" && bulan && tahun) {
    const bulanFix = bulan.toString().padStart(2, "0");
    // Filter Query SQLite berdasarkan bulan & tahun
    sql =
      "SELECT tanker, waktu_masuk, waktu_selesai, tanggal FROM riwayat WHERE strftime('%m', tanggal) = ? AND strftime('%Y', tanggal) = ? ORDER BY id ASC";
    params = [bulanFix, tahun];
  }

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).send("Database Error");

    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Laporan");
    const excelBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });

    res.setHeader(
      "Content-Disposition",
      `attachment; filename=Laporan_${periode}.xlsx`,
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.send(excelBuffer);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server SIAP di port ${PORT}`);
});
