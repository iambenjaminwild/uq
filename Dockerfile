# syntax=docker/dockerfile:1

# ---------- build stage ----------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY server ./server
# server imports shared chart/timeline modules from web/src at runtime (tsx resolves .js→.ts)
COPY web/src ./web/src
COPY web ./web
RUN npm run build

# ---------- runtime stage ----------
FROM node:22-alpine
# yt-dlp + ffmpeg pull audio from video links; fonts let sharp/librsvg render AI collection cover text.
RUN apk add --no-cache yt-dlp ffmpeg fontconfig font-dejavu font-noto && fc-cache -f
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/web/dist ./web/dist
COPY server ./server
# server imports shared chart/timeline modules from web/src at runtime (tsx resolves .js→.ts)
COPY web/src ./web/src
COPY config.example.json ./

# songsDir is required: set USDX_SONGS_DIR (and optionally USDX_PLAYLISTS_DIR, PORT, HOST)
EXPOSE 8484
# Note: keep default user for compatibility with existing root-owned NAS/Unraid bind mounts
# until opt-in PUID/PGID support is added.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8484) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["npx", "tsx", "server/index.ts"]
