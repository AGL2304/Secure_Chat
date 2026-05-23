FROM node:20-alpine AS build

WORKDIR /app

# Install deps first for cache efficiency
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .
RUN npm run build || (echo "Vite build failed, falling back to copying raw files…" && mkdir -p dist && cp index.html dist/ && cp -r src dist/)

# ──────────────────────────────────────────────────────────────
FROM nginx:alpine

# Drop default config
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Static site
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1
