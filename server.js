const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, 'public')));

const DB_FILE = path.join(__dirname, 'database.json');
const MAP_SIZE = 500;

// هيكل قاعدة البيانات المحفوظة
let db = {
  players: {},   // مفهرسة بمعرّف اللاعب الدائم (playerId)
  monsters: [],
  ruins: []
};

// المسيرات النشطة في الذاكرة
let activeMarches = [];

// تحميل قاعدة البيانات من الملف أو إنشاؤها لأول مرة
function loadDatabase() {
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      db = JSON.parse(raw);
      console.log(`تم تحميل قاعدة البيانات بنجاح (${Object.keys(db.players).length} لاعب محفوظ).`);
    } catch (err) {
      console.error('خطأ في قراءة ملف قاعدة البيانات، سيتم إنشاء عالم جديد:', err);
      initNewWorld();
    }
  } else {
    initNewWorld();
    saveDatabase();
  }
}

function initNewWorld() {
  db.monsters = [];
  db.ruins = [];
  for (let i = 1; i <= 35; i++) {
    const lvl = Math.floor(Math.random() * 20) + 1;
    db.monsters.push({
      id: `m_${i}`,
      name: lvl <= 5 ? 'ذئب البرية' : lvl <= 12 ? 'فارس ملعون' : 'سيد الجحيم',
      level: lvl,
      x: Math.floor(Math.random() * (MAP_SIZE - 40)) + 20,
      y: Math.floor(Math.random() * (MAP_SIZE - 40)) + 20
    });
  }
  for (let i = 1; i <= 20; i++) {
    db.ruins.push({
      id: `r_${i}`,
      name: 'مبنى غامض يرجى الحذر',
      x: Math.floor(Math.random() * (MAP_SIZE - 40)) + 20,
      y: Math.floor(Math.random() * (MAP_SIZE - 40)) + 20
    });
  }
}

// حفظ قاعدة البيانات في ملف JSON
function saveDatabase() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  } catch (err) {
    console.error('فشل حفظ قاعدة البيانات:', err);
  }
}

loadDatabase();

// حفظ دوري تلقائي كل 10 ثوانٍ لضمان عدم ضياع أي تقدم
setInterval(saveDatabase, 10000);

// ربط socket.id الحالي بمعرّف اللاعب الدائم
const socketToPlayerId = {};

io.on('connection', (socket) => {
  // دخول اللاعب باستخدام معرّف دائم (playerId) محفوظ في هاتفه/متصفحه
  socket.on('join_world', (data) => {
    const playerId = data.playerId || `pid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    socketToPlayerId[socket.id] = playerId;

    // إذا كان اللاعب موجوداً مسبقاً في قاعدة البيانات نستعيد قلعته بالكامل
    if (db.players[playerId]) {
      db.players[playerId].online = true;
      if (data.name) db.players[playerId].name = data.name;
    } else {
      // إنشاء حساب وقلعة جديدة وحفظها
      db.players[playerId] = {
        id: playerId,
        name: data.name || `قائد_${playerId.slice(-4)}`,
        faction: data.faction || 'vampire',
        x: Math.floor(Math.random() * (MAP_SIZE - 80)) + 40,
        y: Math.floor(Math.random() * (MAP_SIZE - 80)) + 40,
        burned: true,
        debrisCleared: 0,
        brazierLit: false,
        resources: { food: 300, wood: 300, stone: 200, iron: 150, gems: 50, shards: 0 },
        vip: { level: 0, points: 0 },
        buildings: {
          farm: { name: '🌾 المزرعة (طعام)', level: 1, prod: 12 },
          sawmill: { name: '🪵 المنشرة (خشب)', level: 1, prod: 12 },
          quarry: { name: '🪨 المحجر (حجارة)', level: 1, prod: 10 },
          ironMine: { name: '⛓️ منجم الحديد', level: 1, prod: 8 }
        },
        troops: { vampire: 20, werewolf: 20, soul: 15 },
        heroes: [
          { id: 'vlad', name: 'فلاد (مصاص دماء)', level: 1, power: 350 },
          { id: 'garok', name: 'غاروك (مستذئب)', level: 1, power: 340 },
          { id: 'kaelen', name: 'كايلن (قاتل أرواح)', level: 1, power: 360 }
        ],
        online: true
      };
      saveDatabase();
    }

    // إرسال بيانات اللاعب المحفوظة وحالة العالم
    socket.emit('world_init', {
      selfId: playerId,
      playerData: db.players[playerId],
      world: {
        players: db.players,
        monsters: db.monsters,
        ruins: db.ruins,
        marches: activeMarches
      }
    });

    socket.broadcast.emit('player_joined', db.players[playerId]);
  });

  // مزامنة وحفظ تقدم اللاعب (موارد، مباني، جنود، أبطال، VIP)
  socket.on('sync_progress', (savedState) => {
    const playerId = socketToPlayerId[socket.id];
    if (playerId && db.players[playerId]) {
      Object.assign(db.players[playerId], savedState);
      io.emit('player_updated', db.players[playerId]);
    }
  });

  // إطلاق مسيرة استكشاف أو صيد وحوش
  socket.on('start_march', (marchData) => {
    const playerId = socketToPlayerId[socket.id];
    const player = db.players[playerId];
    if (!player) return;

    const march = {
      id: `march_${Date.now()}_${playerId.slice(-4)}`,
      ownerId: playerId,
      ownerName: player.name,
      fromX: player.x,
      fromY: player.y,
      toX: marchData.toX,
      toY: marchData.toY,
      targetType: marchData.targetType,
      tier: marchData.tier || 1,
      troops: marchData.troops,
      startTime: Date.now(),
      duration: marchData.duration || 6000,
      status: 'marching'
    };

    activeMarches.push(march);
    io.emit('march_started', march);

    setTimeout(() => {
      march.status = 'exploring';
      io.emit('march_status', { id: march.id, status: 'exploring' });

      const exploreTime = march.targetType === 'ruin' ? march.tier * 4000 : 2000;
      setTimeout(() => {
        march.status = 'returning';
        march.startTime = Date.now();
        io.emit('march_status', { id: march.id, status: 'returning' });

        const loot = {
          food: 150 * march.tier,
          wood: 150 * march.tier,
          stone: 120 * march.tier,
          iron: 100 * march.tier,
          shards: march.targetType === 'ruin' ? march.tier * 2 : 1
        };

        setTimeout(() => {
          activeMarches = activeMarches.filter(m => m.id !== march.id);
          // إضافة الغنائم مباشرة لقاعدة بيانات اللاعب وحفظها
          if (db.players[playerId]) {
            db.players[playerId].resources.food += loot.food;
            db.players[playerId].resources.wood += loot.wood;
            db.players[playerId].resources.stone += loot.stone;
            db.players[playerId].resources.iron += loot.iron;
            db.players[playerId].resources.shards += loot.shards;
            saveDatabase();
          }
          io.emit('march_finished', { id: march.id, ownerId: playerId, loot });
        }, march.duration);
      }, exploreTime);
    }, march.duration);
  });

  socket.on('disconnect', () => {
    const playerId = socketToPlayerId[socket.id];
    if (playerId && db.players[playerId]) {
      db.players[playerId].online = false;
      saveDatabase(); // حفظ فوري عند مغادرة اللاعب
    }
    delete socketToPlayerId[socket.id];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on ${PORT}`));

