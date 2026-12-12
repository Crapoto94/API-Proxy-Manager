const express = require('express');
const bcrypt = require('bcryptjs');

/**
 * @openapi
 * tags:
 *   name: Users
 *   description: Gestion des utilisateurs de la console APM
 */

module.exports = (app, db, authenticateAdmin) => {
    const router = express.Router();

    /**
     * @openapi
     * /api/users:
     *   get:
     *     tags: [Users]
     *     summary: Liste tous les utilisateurs
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Liste des utilisateurs
     */
    router.get('/', authenticateAdmin, async (req, res) => {
        try {
            const users = await db.all('SELECT id, username, email, role, is_ad, password, totp_enabled, totp_enabled_at, last_login, recovery_codes, is_disabled, disabled_at, disabled_by, created_at FROM users');
            // Jamais de hash ni de secret renvoyé : seulement l'état (double authentification, mot de passe par défaut)
            const out = await Promise.all(users.map(async ({ password, recovery_codes, ...u }) => ({
                ...u,
                totp_enabled: !!u.totp_enabled,
                is_disabled: !!u.is_disabled,
                recovery_left: u.totp_enabled ? JSON.parse(recovery_codes || '[]').length : null,
                default_password: !u.is_ad && !!password && (await bcrypt.compare('admin', password).catch(() => false)),
            })));
            res.json(out);
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    // --- ROLES API ---
    router.get('/roles', authenticateAdmin, async (req, res) => {
        try {
            const roles = await db.all('SELECT * FROM roles');
            // Parse permissions back to array
            const parsedRoles = roles.map(r => ({
                ...r,
                permissions: JSON.parse(r.permissions || '[]')
            }));
            res.json(parsedRoles);
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    router.post('/roles', authenticateAdmin, async (req, res) => {
        const { name, permissions } = req.body;
        if (!name) return res.status(400).json({ message: 'Le nom du rôle est requis' });
        try {
            const result = await db.run(
                'INSERT INTO roles (name, permissions) VALUES (?, ?)',
                [name, JSON.stringify(permissions || [])]
            );
            res.status(201).json({ id: result.lastID, name, permissions: permissions || [] });
        } catch (error) {
            if (error.message.includes('UNIQUE constraint failed')) {
                return res.status(400).json({ message: 'Ce rôle existe déjà' });
            }
            res.status(500).json({ message: error.message });
        }
    });

    router.put('/roles/:id', authenticateAdmin, async (req, res) => {
        const { id } = req.params;
        const { name, permissions } = req.body;
        try {
            await db.run(
                'UPDATE roles SET name = ?, permissions = ? WHERE id = ?',
                [name, JSON.stringify(permissions || []), id]
            );
            res.json({ message: 'Rôle mis à jour' });
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    router.delete('/roles/:id', authenticateAdmin, async (req, res) => {
        const { id } = req.params;
        try {
            await db.run('DELETE FROM roles WHERE id = ?', [id]);
            res.json({ message: 'Rôle supprimé' });
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });
    // -----------------

    /**
     * @openapi
     * /api/users:
     *   post:
     *     tags: [Users]
     *     summary: Créer un nouvel utilisateur
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               username:
     *                 type: string
     *               password:
     *                 type: string
     *               email:
     *                 type: string
     *               role:
     *                 type: string
     *     responses:
     *       201:
     *         description: Utilisateur créé
     */
    router.post('/', authenticateAdmin, async (req, res) => {
        const { username, password, email, role, is_ad } = req.body;
        
        // Mode local : mot de passe requis. Mode AD : mot de passe facultatif
        const isAdUser = is_ad ? 1 : 0;
        if (!username || (!password && !isAdUser)) {
            return res.status(400).json({ message: 'Nom d’utilisateur et mot de passe requis' });
        }

        try {
            const hashedPassword = password ? await bcrypt.hash(password, 10) : '';
            const result = await db.run(
                'INSERT INTO users (username, password, email, role, is_ad, created_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
                [username, hashedPassword, email || '', role || 'user', isAdUser]
            );
            res.status(201).json({ id: result.lastID, username, email, role, is_ad: isAdUser });
            app.locals.notifySecurity?.({ action: 'Nouveau compte dans la console APM', keyName: username, req, sensitive: (role || 'user') === 'admin',
                details: [`Rôle : ${role || 'user'}`, `Type : ${isAdUser ? 'compte Active Directory' : 'compte local'}`, `Mail : ${email || '—'}`],
                footer: 'Alerte automatique de l\'APM (comptes de la console). Si ce compte n\'est pas attendu, supprimez-le dans la page « Utilisateurs ».' });
        } catch (error) {
            if (error.message.includes('UNIQUE constraint failed')) {
                return res.status(400).json({ message: 'Cet utilisateur existe déjà' });
            }
            res.status(500).json({ message: error.message });
        }
    });

    /**
     * @openapi
     * /api/users/{id}:
     *   put:
     *     tags: [Users]
     *     summary: Modifier un utilisateur
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: integer
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Utilisateur mis à jour
     */
    /**
     * Désactive ou réactive un compte (sans le supprimer). Corps : { disabled: true|false }.
     * Garde-fous : pas sur son propre compte, jamais le dernier administrateur actif.
     */
    router.post('/:id/disable', authenticateAdmin, async (req, res) => {
        const disabled = req.body?.disabled !== false;
        const u = await db.get('SELECT id, username, role, is_disabled FROM users WHERE id = ?', [req.params.id]);
        if (!u) return res.status(404).json({ message: 'Compte introuvable' });
        if (disabled && u.id === req.user.id) return res.status(400).json({ message: 'Vous ne pouvez pas désactiver votre propre compte' });
        if (disabled && u.role === 'admin') {
            const n = (await db.get("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND COALESCE(is_disabled, 0) = 0 AND id <> ?", [u.id])).n;
            if (!n) return res.status(400).json({ message: 'Impossible : ce serait le dernier administrateur actif' });
        }
        await db.run(disabled ? "UPDATE users SET is_disabled = 1, disabled_at = CURRENT_TIMESTAMP, disabled_by = ? WHERE id = ?" : 'UPDATE users SET is_disabled = 0, disabled_at = NULL, disabled_by = NULL WHERE id = ?',
            disabled ? [req.user.username, u.id] : [u.id]);
        await require('../account_status').refresh();
        res.json({ id: u.id, is_disabled: disabled });
        app.locals.notifySecurity?.({ action: disabled ? 'Compte de la console désactivé' : 'Compte de la console réactivé', keyName: u.username, req, sensitive: !disabled && u.role === 'admin',
            details: [`Rôle : ${u.role}`, disabled ? 'Le compte ne peut plus se connecter ; ses sessions en cours sont refusées.' : 'Le compte peut de nouveau se connecter.'],
            footer: "Alerte automatique de l'APM (comptes de la console)." });
    });

    router.put('/:id', authenticateAdmin, async (req, res) => {
        const { id } = req.params;
        const { username, email, role, password, is_ad } = req.body;
        const isAdUser = is_ad !== undefined ? (is_ad ? 1 : 0) : null;

        try {
            if (password) {
                const hashedPassword = await bcrypt.hash(password, 10);
                if (isAdUser !== null) {
                    await db.run(
                        'UPDATE users SET username = ?, email = ?, role = ?, password = ?, is_ad = ? WHERE id = ?',
                        [username, email, role, hashedPassword, isAdUser, id]
                    );
                } else {
                    await db.run(
                        'UPDATE users SET username = ?, email = ?, role = ?, password = ? WHERE id = ?',
                        [username, email, role, hashedPassword, id]
                    );
                }
            } else {
                if (isAdUser !== null) {
                    await db.run(
                        'UPDATE users SET username = ?, email = ?, role = ?, is_ad = ? WHERE id = ?',
                        [username, email, role, isAdUser, id]
                    );
                } else {
                    await db.run(
                        'UPDATE users SET username = ?, email = ?, role = ? WHERE id = ?',
                        [username, email, role, id]
                    );
                }
            }
            res.json({ message: 'Utilisateur mis à jour' });
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    /**
     * @openapi
     * /api/users/{id}:
     *   delete:
     *     tags: [Users]
     *     summary: Supprimer un utilisateur
     *     parameters:
     *       - in: path
     *         name: id
     *         required: true
     *         schema:
     *           type: integer
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Utilisateur supprimé
     */
    router.delete('/:id', authenticateAdmin, async (req, res) => {
        const { id } = req.params;
        
        // Empêcher la suppression du compte admin principal si c'est le dernier
        if (id == 1) {
            return res.status(403).json({ message: 'Impossible de supprimer le compte administrateur principal' });
        }

        try {
            await db.run('DELETE FROM users WHERE id = ?', [id]);
            res.json({ message: 'Utilisateur supprimé' });
        } catch (error) {
            res.status(500).json({ message: error.message });
        }
    });

    app.use('/api/users', router);
};
