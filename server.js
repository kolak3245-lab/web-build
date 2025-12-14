const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { spawn } = require('child_process');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);

// --- Konfigurasi Port Server ---
const PORT = process.env.PORT || 3000;

// --- Path Frontend (folder server.js ini secara langsung melayani index.html) ---
// Frontend kini digabung dalam satu file HTML dan akan di-serve dari root proyek
// Oleh karena itu, kita tidak perlu lagi folder 'public' terpisah untuk static files
// Jika Anda ingin tetap menggunakan folder 'public', ganti:
// app.use(express.static(path.join(__dirname, 'public')));
// dan pastikan index.html ada di folder 'public'.
// Namun, untuk "gaskeun semua nya" dalam satu file, kita akan melayani index.html secara langsung.

// --- Konfigurasi Socket.IO ---
const io = new Server(server, {
    cors: {
        origin: "*", // Untuk pengujian/debug, izinkan dari mana saja.
        methods: ["GET", "POST"]
    }
});

// Middleware CORS untuk Express
app.use(cors());

// --- MAP untuk menyimpan Current Working Directory (CWD) per klien ---
const clientCwd = new Map();

// --- Middleware untuk melayani file index.html sebagai halaman utama ---
// Ini akan melayani index.html saat ada request ke root URL (/)
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// --- Logika Penanganan Koneksi Socket.IO ---
io.on('connection', (socket) => {
    console.log(`[${socket.id}] Client connected.`);

    // --- Inisialisasi CWD untuk klien ---
    const termuxHome = process.env.HOME || '/data/data/com.termux/files/home';
    const initialCwd = termuxHome;
    clientCwd.set(socket.id, initialCwd);

    // --- Ambil user dan hostname dari lingkungan Termux ---
    const userName = process.env.USER || 'u0_a237';
    const hostName = process.env.HOSTNAME || 'SuburDev';

    // --- Kirim pesan sambutan dan info user ke klien ---
    socket.emit('output', `<span class="green">Connected to Termux web shell.</span>`);
    socket.emit('output', `<span class="green">Running as user: ${userName} on ${hostName}.</span>`);
    socket.emit('output', `\n`);
    socket.emit('user-info', { user: userName, host: hostName, home: termuxHome });
    socket.emit('prompt-update', clientCwd.get(socket.id));


    socket.on('command', (commandInput) => {
        const command = commandInput.trim();
        if (!command) { // Abaikan command kosong
            socket.emit('prompt-update', clientCwd.get(socket.id));
            return;
        }

        console.log(`[${socket.id}] Executing: '${command}' in CWD: ${clientCwd.get(socket.id)}`);

        // --- Variabel untuk perintah akhir dan path Termux ---
        let finalCommand = command;
        const PKG_PATH = '/data/data/com.termux/files/usr/bin/pkg';
        const termuxPathEnv = '/data/data/com.termux/files/usr/bin:/data/data/com.termux/files/usr/sbin:/data/data/com.termux/files/usr/bin/applets';


        // --- Logika penanganan perintah `pkg` ---
        if (command.startsWith('pkg ')) {
            const pkgParts = command.split(/\s+/);
            const subCommand = pkgParts[1];
            const restOfArgs = pkgParts.slice(2).join(' ');

            if (subCommand === 'install' || subCommand === 'upgrade') {
                if (!command.includes(' -y') && !command.includes('-y ') && !command.includes('--yes')) {
                    finalCommand = `${PKG_PATH} ${subCommand} ${restOfArgs} -y`;
                } else {
                    finalCommand = `${PKG_PATH} ${subCommand} ${restOfArgs}`;
                }
            } else if (subCommand === 'update' || subCommand === 'fix-repo' || subCommand === 'autoremove' || subCommand === 'autoclean') {
                finalCommand = `${PKG_PATH} ${subCommand} ${restOfArgs}`; // Perintah ini tidak butuh -y
            } else {
                finalCommand = `${PKG_PATH} ${subCommand} ${restOfArgs}`;
            }
        }


        // --- Penanganan khusus untuk 'cd' ---
        if (command.startsWith('cd ')) {
            const targetDir = command.substring(3).trim();
            const currentCwd = clientCwd.get(socket.id);
            const resolvedPath = path.resolve(currentCwd, targetDir);

            const checkDir = spawn('bash', ['-c', `test -d "${resolvedPath}" && pwd`], { 
                cwd: currentCwd,
                shell: '/data/data/com.termux/files/usr/bin/bash',
                env: { ...process.env, PATH: termuxPathEnv }
            });
            let newCwdOutput = '';

            checkDir.stdout.on('data', (data) => {
                newCwdOutput += data.toString();
            });

            checkDir.stderr.on('data', (data) => {
                socket.emit('output', `<span class="red">${data.toString()}</span>`);
            });

            checkDir.on('close', (code) => {
                if (code === 0) {
                    const actualNewCwd = newCwdOutput.trim();
                    clientCwd.set(socket.id, actualNewCwd);
                    socket.emit('prompt-update', actualNewCwd);
                } else {
                    socket.emit('prompt-update', clientCwd.get(socket.id));
                }
            });
            return;
        }


        // --- Eksekusi perintah lainnya ---
        const child = spawn('bash', ['-c', finalCommand], {
            cwd: clientCwd.get(socket.id),
            shell: '/data/data/com.termux/files/usr/bin/bash',
            env: {
                ...process.env,
                PATH: termuxPathEnv
            }
        });

        child.stdout.on('data', (data) => {
            socket.emit('output', data.toString());
        });

        child.stderr.on('data', (data) => {
            socket.emit('output', `<span class="red">${data.toString()}</span>`);
        });

        child.on('close', (code) => {
            if (code !== 0) {
                // socket.emit('output', `<span class="red">Command "${command}" exited with code ${code}.</span>`);
            }
            socket.emit('prompt-update', clientCwd.get(socket.id));
            console.log(`[${socket.id}] Command '${command}' exited with code ${code}`);
        });

        child.on('error', (err) => {
            console.error(`[${socket.id}] Failed to start command '${command}':`, err);
            socket.emit('output', `<span class="red">Error executing command: ${err.message}. Make sure bash path is correct.</span>`);
            socket.emit('prompt-update', clientCwd.get(socket.id));
        });
    });

    socket.on('disconnect', () => {
        console.log(`[${socket.id}] Client disconnected.`);
        clientCwd.delete(socket.id);
    });
});

// --- Mulai Server HTTP ---
server.listen(PORT, () => {
    console.log(`Web Terminal Backend running on port ${PORT}`);
    console.log(`Access your Termux Web Terminal at http://localhost:${PORT} or http://<Your_Termux_IP>:${PORT}`);
});
