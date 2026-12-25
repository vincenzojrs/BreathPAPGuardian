# SPDX-License-Identifier: GPL-3.0-or-later
FROM python:3.14-alpine@sha256:9d944bbbe74e157fd2489f44c5217fdf29c5edde90a11f1a99626570ae0ce193
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY local ./local
COPY app ./app
COPY archive ./archive
COPY engine ./engine
RUN mkdir /data && chown 10001:10001 /data
USER 10001:10001
EXPOSE 8766
CMD ["python", "local/server.py", "--bind", "0.0.0.0", "--data-dir", "/data"]
