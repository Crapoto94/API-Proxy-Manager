module.exports = function(app, db, authenticateAdmin) {
    // Email Templates API
    // Deux schémas existent : récent (name, content) et historique importé d'AppDSI (slug, label, body,
    // context), celui de la base de prod. Les colonnes sont détectées pour que la page fonctionne avec les deux.
    let cols = null;
    const tplCols = async () => {
        if (!cols) {
            const names = (await db.all('PRAGMA table_info(email_templates)')).map(c => c.name);
            cols = names.includes('body')
                ? { name: 'label', content: 'body', slug: names.includes('slug') }
                : { name: 'name', content: 'content', slug: false };
        }
        return cols;
    };
    const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `modele_${Date.now()}`;

    app.get('/api/email-templates', authenticateAdmin, async (req, res) => {
        try {
            const c = await tplCols();
            const templates = await db.all(`SELECT id, ${c.name} AS name, subject, ${c.content} AS content${c.slug ? ', slug' : ''} FROM email_templates ORDER BY id`);
            res.json(templates);
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la récupération des modèles', error: error.message });
        }
    });

    app.post('/api/email-templates', authenticateAdmin, async (req, res) => {
        const { name, subject, content } = req.body;
        try {
            const c = await tplCols();
            if (c.slug) await db.run(`INSERT INTO email_templates (slug, ${c.name}, subject, ${c.content}) VALUES (?, ?, ?, ?)`, [slugify(name), name, subject, content]);
            else await db.run(`INSERT INTO email_templates (${c.name}, subject, ${c.content}) VALUES (?, ?, ?)`, [name, subject, content]);
            res.json({ message: 'Modèle créé avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la création du modèle', error: error.message });
        }
    });

    app.put('/api/email-templates/:id', authenticateAdmin, async (req, res) => {
        const { name, subject, content } = req.body;
        try {
            const c = await tplCols();
            await db.run(`UPDATE email_templates SET ${c.name} = ?, subject = ?, ${c.content} = ? WHERE id = ?`, [name, subject, content, req.params.id]);
            res.json({ message: 'Modèle mis à jour avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la mise à jour du modèle', error: error.message });
        }
    });

    app.delete('/api/email-templates/:id', authenticateAdmin, async (req, res) => {
        try {
            await db.run('DELETE FROM email_templates WHERE id = ?', [req.params.id]);
            res.json({ message: 'Modèle supprimé avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la suppression du modèle', error: error.message });
        }
    });

    // Messages API
    app.get('/api/messages', authenticateAdmin, async (req, res) => {
        try {
            const messages = await db.all('SELECT * FROM messages ORDER BY code ASC');
            res.json(messages);
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la récupération des messages', error: error.message });
        }
    });

    app.get('/api/messages/code/:code', async (req, res) => {
        try {
            const message = await db.get('SELECT * FROM messages WHERE code = ?', [req.params.code]);
            res.json(message || { content: '' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la récupération du message', error: error.message });
        }
    });

    app.post('/api/messages', authenticateAdmin, async (req, res) => {
        const { code, libelle, content } = req.body;
        try {
            await db.run('INSERT INTO messages (code, libelle, content) VALUES (?, ?, ?)', [code, libelle, content]);
            res.json({ message: 'Message créé avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la création du message', error: error.message });
        }
    });

    app.put('/api/messages/:id', authenticateAdmin, async (req, res) => {
        const { code, libelle, content } = req.body;
        try {
            await db.run('UPDATE messages SET code = ?, libelle = ?, content = ? WHERE id = ?', [code, libelle, content, req.params.id]);
            res.json({ message: 'Message mis à jour avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la mise à jour du message', error: error.message });
        }
    });

    app.delete('/api/messages/:id', authenticateAdmin, async (req, res) => {
        try {
            await db.run('DELETE FROM messages WHERE id = ?', [req.params.id]);
            res.json({ message: 'Message supprimé avec succès' });
        } catch (error) {
            res.status(500).json({ message: 'Erreur lors de la suppression du message', error: error.message });
        }
    });
};
