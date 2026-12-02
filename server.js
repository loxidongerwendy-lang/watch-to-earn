const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const fs = require('fs');
const app = express();
app.use(express.json());
app.use(cors());
app.use(express.static(__dirname));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

pool.query(`
  CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, username TEXT UNIQUE, password TEXT, balance REAL DEFAULT 0, last_watch TEXT DEFAULT '', last_bonus TEXT DEFAULT '', referrer TEXT, videos_watched INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS history (id SERIAL PRIMARY KEY, user_id INTEGER, type TEXT, amount REAL, date TEXT);
  CREATE TABLE IF NOT EXISTS withdrawals (id SERIAL PRIMARY KEY, user_id INTEGER, username TEXT, amount REAL, method TEXT, details TEXT, status TEXT DEFAULT 'pending', date TEXT);
`).catch(err => console.error("Erreur tables", err));

app.post('/api/register', async (req, res) => {
    const { username, password, referrer } = req.body;
    if (!username || !password) return res.status(400).json({ error: "Remplis tous les champs." });
    try {
        const userExists = await pool.query("SELECT * FROM users WHERE username = $1", [username]);
        if (userExists.rows.length > 0) return res.status(400).json({ error: "Ce nom est déjà pris." });
        await pool.query("INSERT INTO users (username, password, balance, referrer) VALUES ($1, $2, 5, $3)", [username, password, referrer || null]);
        if (referrer) await pool.query("UPDATE users SET balance = balance + 1 WHERE username = $1", [referrer]);
        res.json({ success: true, message: "Compte créé avec 5$ !" });
    } catch (err) { res.status(500).json({ error: "Erreur serveur." }); }
});

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const result = await pool.query("SELECT * FROM users WHERE username = $1 AND password = $2", [username, password]);
        if (result.rows.length === 0) return res.status(400).json({ error: "Nom ou mot de passe incorrect." });
        res.json({ success: true, username: result.rows[0].username });
    } catch (err) { res.status(500).json({ error: "Erreur serveur" }); }
});

app.get('/api/videos', (req, res) => {
    try { res.json(JSON.parse(fs.readFileSync('videos.json', 'utf8'))); } catch (e) { res.json([]); }
});

app.get('/api/profile/:username', async (req, res) => {
    try {
        const userResult = await pool.query("SELECT * FROM users WHERE username = $1", [req.params.username]);
        if (userResult.rows.length === 0) return res.status(404).json({ error: "Utilisateur non trouvé" });
        const user = userResult.rows[0];
        const today = new Date().toISOString().split('T')[0]; 
        const historyResult = await pool.query("SELECT * FROM history WHERE user_id = $1 ORDER BY id DESC LIMIT 15", [user.id]);
        const teamResult = await pool.query("SELECT COUNT(*) as count FROM users WHERE referrer = $1", [req.params.username]);
        res.json({ user, history: historyResult.rows, today, teamCount: parseInt(teamResult.rows[0].count) });
    } catch (err) { res.status(500).json({ error: "Erreur serveur" }); }
});

app.post('/api/earn', async (req, res) => {
    const { amount, username } = req.body;
    try {
        const userResult = await pool.query("SELECT * FROM users WHERE username = $1", [username]);
        if (userResult.rows.length === 0) return res.status(400).json({ error: "Utilisateur non trouvé." });
        const user = userResult.rows[0];
        const today = new Date().toISOString().split('T')[0];
        if (user.last_watch === today) return res.status(400).json({ error: "Déjà regardé aujourd'hui !" });

        let multiplier = 1;
        if (user.videos_watched >= 5 && user.videos_watched < 10) multiplier = 1.2;
        if (user.videos_watched >= 10) multiplier = 1.5;
        
        const finalReward = amount * multiplier;
        const newBalance = user.balance + finalReward;
        const newWatchCount = user.videos_watched + 1;
        
        await pool.query("UPDATE users SET balance = $1, videos_watched = $2, last_watch = $3 WHERE id = $4", [newBalance, newWatchCount, today, user.id]);
        const dateStr = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }).toUpperCase();
        await pool.query("INSERT INTO history (user_id, type, amount, date) VALUES ($1, 'gain', $2, $3)", [user.id, finalReward, dateStr]);
        
        if (user.referrer) await pool.query("UPDATE users SET balance = balance + 1 WHERE username = $1", [user.referrer]);
        res.json({ success: true, newBalance: newBalance, newWatchCount: newWatchCount });
    } catch (err) { res.status(500).json({ error: "Erreur serveur" }); }
});

app.post('/api/withdraw', async (req, res) => {
    const { amount, method, username, details } = req.body;
    if (amount < 10) return res.status(400).json({ error: "Minimum 10$." });
    try {
        const userResult = await pool.query("SELECT * FROM users WHERE username = $1", [username]);
        const user = userResult.rows[0];
        const currentBalance = Math.round(user.balance * 100) / 100;
        const requestedAmount = Math.round(amount * 100) / 100;
        if (currentBalance < requestedAmount) return res.status(400).json({ error: "Solde insuffisant." });
        
        const newBalance = currentBalance - requestedAmount;
        await pool.query("UPDATE users SET balance = $1 WHERE id = $2", [newBalance, user.id]);
        const dateStr = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }).toUpperCase();
        await pool.query("INSERT INTO history (user_id, type, amount, date) VALUES ($1, 'retrait', $2, $3)", [user.id, -requestedAmount, dateStr]);
        await pool.query("INSERT INTO withdrawals (user_id, username, amount, method, details, date) VALUES ($1, $2, $3, $4, $5, $6)", [user.id, username, requestedAmount, method, details, dateStr]);
        res.json({ success: true, newBalance: newBalance, message: "Demande envoyée !" });
    } catch (err) { res.status(500).json({ error: "Erreur serveur" }); }
});

app.get('/api/admin/withdrawals', async (req, res) => {
    try { const result = await pool.query("SELECT * FROM withdrawals WHERE status = 'pending' ORDER BY id DESC"); res.json(result.rows); } catch (err) { res.status(500).json({ error: "Erreur" }); }
});

app.post('/api/admin/pay', async (req, res) => {
    try { await pool.query("UPDATE withdrawals SET status = 'paid' WHERE id = $1", [req.body.id]); res.json({ success: true }); } catch (err) { res.status(500).json({ error: "Erreur" }); }
});

// ROUTE POUR LES UTILISATEURS (Celle qui manquait !)
app.get('/api/admin/users', async (req, res) => {
    try {
        const result = await pool.query("SELECT id, username, balance, videos_watched, referrer FROM users ORDER BY id DESC");
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: "Erreur" }); }
});

app.post('/api/bonus', (req, res) => { res.status(400).json({ error: "Bientôt disponible" }); });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => { console.log("✅ Serveur lancé sur le port " + PORT); });
