#!/bin/sh
# Active l'accès HTTPS direct au backend de secours si son certificat est présent.
if [ -s /etc/nginx/certs/backup.crt ] && [ -s /etc/nginx/certs/backup.key ]; then
    cp /etc/nginx/apm/backup-https.conf /etc/nginx/conf.d/backup-https.conf
    echo "[APM] HTTPS du backend de secours actif (port 8443 du conteneur)"
else
    rm -f /etc/nginx/conf.d/backup-https.conf
    echo "[APM] Pas de certificat dans /etc/nginx/certs : HTTPS du backend de secours inactif"
fi
