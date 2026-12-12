#!/bin/sh
# Certificat auto-signé (5 ans) pour l'accès HTTPS direct aux backends de secours, par adresse IP.
# Usage, sur le serveur, à la racine du dépôt : sh scripts/gen-backup-cert.sh 10.103.130.106
# La clé reste sur le serveur (certs/ est exclu de git) ; relancer puis redémarrer apm-frontend pour renouveler.
set -e
IP="${1:?adresse IP du serveur}"
mkdir -p certs && cd certs
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 1825 \
  -keyout backup.key -out backup.crt \
  -subj "/CN=APM secours $IP" \
  -addext "subjectAltName=IP:$IP" \
  -addext "keyUsage=digitalSignature,keyEncipherment" -addext "extendedKeyUsage=serverAuth"
chmod 644 backup.crt
openssl x509 -in backup.crt -noout -subject -enddate -fingerprint -sha256
