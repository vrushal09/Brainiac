@echo off
rem Creates a local https certificate for localhost (needed because Slack only allows https redirects).
rem It only writes two files into assistant_db\certs. It does not change your system or browser trust.
set OPENSSL=openssl
where openssl >nul 2>nul || set OPENSSL="C:\Program Files\Git\usr\bin\openssl.exe"
set CERT_DIR=%~dp0..\assistant_db\certs
if not exist "%CERT_DIR%" mkdir "%CERT_DIR%"
%OPENSSL% req -x509 -newkey rsa:2048 -nodes -sha256 -days 825 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout "%CERT_DIR%\localhost-key.pem" -out "%CERT_DIR%\localhost.pem"
echo Done. Your browser will warn once about the certificate: choose Advanced, then continue to localhost.
