FROM node:24-alpine
WORKDIR /app
COPY scripts/route-review-server.js scripts/route-review-server.js
COPY tools/route-review/ tools/route-review/
COPY vendor/ node_modules/maplibre-gl/dist/
COPY assets/fonts/ assets/fonts/
ENV HOST=0.0.0.0 PORT=8789 REVIEW_DATA_DIR=/review-data
USER node
EXPOSE 8789
LABEL org.qtopo.component="route-review"
CMD ["node", "scripts/route-review-server.js"]
