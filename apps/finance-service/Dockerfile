# EnterpriseX finance-service image. NOT BUILT in the authoring environment (no Docker available).
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY apps/finance-service/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY apps/finance-service/engine engine
COPY apps/finance-service/app app
RUN useradd --system --uid 10001 erp && chown -R erp /srv
USER erp
EXPOSE 8100
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=2).status==200 else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8100", "--no-server-header"]
