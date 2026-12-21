FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM deps AS build
# Vite inlines VITE_* at build time — they must be build args, not runtime env.
ARG VITE_API_BASE_URL=/api
ARG VITE_USE_MOCKS=false
ARG VITE_WHATSAPP_APP_ID=
ARG VITE_WHATSAPP_CONFIG_ID=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_USE_MOCKS=$VITE_USE_MOCKS \
    VITE_WHATSAPP_APP_ID=$VITE_WHATSAPP_APP_ID \
    VITE_WHATSAPP_CONFIG_ID=$VITE_WHATSAPP_CONFIG_ID
COPY . .
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev
COPY --from=build /app/.output ./.output
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
