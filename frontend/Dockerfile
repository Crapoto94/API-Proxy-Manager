# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm install

# Copy source code and build
COPY . .
ARG VITE_API_URL
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

# Production stage
FROM nginx:alpine

# Copy built assets from builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

# Configuration nginx : SPA + relais /api vers le backend (voir nginx.conf)
COPY nginx.conf /etc/nginx/conf.d/default.conf

# HTTPS direct vers le backend de secours, activé au démarrage si un certificat est monté
COPY tls/backup-https.conf /etc/nginx/apm/backup-https.conf
COPY tls/40-apm-tls.sh /docker-entrypoint.d/40-apm-tls.sh
RUN sed -i 's/$//' /docker-entrypoint.d/40-apm-tls.sh && chmod +x /docker-entrypoint.d/40-apm-tls.sh

# Expose port
EXPOSE 80 8443

CMD ["nginx", "-g", "daemon off;"]
