const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const CANVAS_WIDTH = 1000;
const CANVAS_HEIGHT = 600;

const SUN = { x: 500, y: 250, radius: 70 };
const TREES = [
    { x: 100, y: 360, w: 50, h: 240 }, { x: 220, y: 340, w: 70, h: 260 },
    { x: 350, y: 380, w: 40, h: 220 }, { x: 700, y: 320, w: 80, h: 280 },
    { x: 850, y: 350, w: 60, h: 250 }
];

let rooms = {};
let matchmakingQueue = [];

function createRoomId() { return Math.random().toString(36).substring(2, 8).toUpperCase(); }

function initRoom(roomId) {
    rooms[roomId] = { id: roomId, players: {}, targets: {}, targetIdCounter: 0 };
}

io.on('connection', (socket) => {
    socket.on('create_room', (playerData) => {
        let roomId = createRoomId(); initRoom(roomId); joinRoom(socket, roomId, playerData);
        socket.emit('room_created', roomId);
    });

    socket.on('join_room', ({ roomId, playerData }) => {
        if (rooms[roomId] && Object.keys(rooms[roomId].players).length < 2) joinRoom(socket, roomId, playerData);
        else socket.emit('error_message', 'Room full or does not exist.');
    });

    socket.on('find_match', (playerData) => {
        if (matchmakingQueue.length > 0) {
            let opponent = matchmakingQueue.shift(); let roomId = createRoomId(); initRoom(roomId);
            opponent.socket.join(roomId); joinRoom(opponent.socket, roomId, opponent.playerData);
            joinRoom(socket, roomId, playerData); io.to(roomId).emit('match_found', roomId);
        } else {
            matchmakingQueue.push({ socket, playerData });
        }
    });

    function joinRoom(sock, roomId, data) {
        sock.join(roomId); sock.roomId = roomId; 
        rooms[roomId].players[sock.id] = {
            id: sock.id, username: data.username, score: 0, rounds: 0,
            x: 0, y: 0, bullets: 6, isRecoiling: false, isReloading: false, rotation: 0
        };
        io.to(roomId).emit('update_players', rooms[roomId].players);
    }

    socket.on('client_state', (state) => {
        let r = socket.roomId;
        if (r && rooms[r] && rooms[r].players[socket.id]) {
            let p = rooms[r].players[socket.id];
            p.x = state.x; p.y = state.y; p.bullets = state.bullets; p.isRecoiling = state.isRecoiling; 
            p.isReloading = state.isReloading; p.rotation = state.rotation;
        }
    });

    socket.on('shoot', (clickData) => {
        let r = socket.roomId; if (!r || !rooms[r]) return;
        let room = rooms[r]; let hitTargetId = null;

        for (let id in room.targets) {
            let t = room.targets[id];
            if (!t.isDead && Math.hypot(clickData.x - t.x, clickData.y - t.y) < t.radius) {
                let isHidden = false;
                for (let tree of TREES) {
                    if (t.x > tree.x && t.x < tree.x + tree.w && t.y > tree.y) { isHidden = true; break; }
                }
                if (!isHidden) { hitTargetId = id; break; }
            }
        }

        if (hitTargetId) {
            let t = room.targets[hitTargetId];
            t.isDead = true; t.vy = 8; t.vx = 0; 
            
            let points = (Math.hypot(t.x - SUN.x, t.y - SUN.y) < SUN.radius) ? 2 : 1;
            room.players[socket.id].score += points;
            
            io.to(r).emit('target_hit', { targetId: hitTargetId, hitX: t.x, hitY: t.y, shooterId: socket.id });

            // 6 targets to win a round
            if (room.players[socket.id].score >= 6) {
                room.players[socket.id].rounds += 1;
                
                // Reset scores and clear the sky for the next round
                for(let pid in room.players) room.players[pid].score = 0;
                room.targets = {}; 
                
                // First to 2 rounds wins the match
                if (room.players[socket.id].rounds >= 2) {
                    io.to(r).emit('game_over', { winnerName: room.players[socket.id].username });
                    setTimeout(() => { if (rooms[r]) delete rooms[r]; }, 5000);
                } else {
                    io.to(r).emit('round_won', { winnerName: room.players[socket.id].username });
                }
            }
        }
    });

    socket.on('disconnect', () => {
        matchmakingQueue = matchmakingQueue.filter(p => p.socket.id !== socket.id);
        let r = socket.roomId;
        if (r && rooms[r]) {
            delete rooms[r].players[socket.id]; io.to(r).emit('player_disconnected');
            if (Object.keys(rooms[r].players).length === 0) delete rooms[r];
        }
    });
});

setInterval(() => {
    for (let roomId in rooms) {
        let room = rooms[roomId];
        for (let id in room.targets) {
            let t = room.targets[id];
            t.x += t.vx; t.y += t.vy;
            if (!t.isDead) { t.time += 0.05; t.y = t.startY + Math.sin(t.time) * t.amplitude; }
            if (t.x > CANVAS_WIDTH + 50 || t.x < -50 || t.y > CANVAS_HEIGHT + 50) delete room.targets[id];
        }

        if (Object.keys(room.targets).length < 3 && Math.random() < 0.03) {
            let goesRight = Math.random() > 0.5;
            let newTarget = {
                id: room.targetIdCounter++, x: goesRight ? -30 : CANVAS_WIDTH + 30,
                startY: Math.random() * (CANVAS_HEIGHT / 2) + 50, y: 0, radius: 15,
                vx: goesRight ? (3 + Math.random() * 2) : -(3 + Math.random() * 2), vy: 0,
                time: 0, amplitude: 20 + Math.random() * 30, isDead: false
            };
            room.targets[newTarget.id] = newTarget;
        }
        io.to(roomId).emit('sync_game', { targets: room.targets, players: room.players });
    }
}, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));