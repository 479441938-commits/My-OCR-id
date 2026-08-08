#!/usr/bin/env node
/**
 * 陶瓷工艺实验数据台 · 公网 OCR 代理（零依赖，仅 Node 内置模块）
 *
 * 用途：让手机端 / 任意联网设备通过公网地址调用百度手写 OCR。
 * 与本地 ceramic-ocr-proxy.js 兼容同一请求协议： POST /ocr  { image, key?, secret? }
 *
 * 部署（以 Render 免费版为例）：
 *   1) 把本文件 + 一个最小 package.json（{"name":"ceramic-ocr-proxy","scripts":{"start":"node server.js"}}）
 *      推到你自己的 GitHub 仓库
 *   2) Render 新建 Web Service，连该仓库，Start Command 填： node server.js
 *   3) 设置环境变量： BAIDU_OCR_KEY、BAIDU_OCR_SECRET（你的百度 API Key / Secret Key）
 *   4) 部署完成后拿到 https://xxx.onrender.com，填进工作台 OCR 设置里的「代理地址」
 *   手机端打开工作台 → 上传照片 → 即可自动识别回填。
 *
 * 安全说明：
 *   - 百度密钥走服务端环境变量，前端只发送图片 base64，密钥不外泄给浏览器/第三方。
 *   - 图片仅经本服务中转至百度，不落盘、不留存。
 *   - 若需更严格，可在平台防火墙限制来源，或给本服务加一层简单调用密钥（前端在请求头携带）。
 */
const http = require('http');
const https = require('https');
const URL = require('url').URL;
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8787;
const ENV_KEY = process.env.BAIDU_OCR_KEY || '';
const ENV_SECRET = process.env.BAIDU_OCR_SECRET || '';

// 可选静态托管：把工作台 HTML 放同目录（或设置 STATIC_DIR / INDEX_FILE），即可代理+工作台一体部署
const STATIC_DIR = process.env.STATIC_DIR || __dirname;
const INDEX_FILE = process.env.INDEX_FILE || 'index.html';
const INDEX_PATH = path.join(STATIC_DIR, INDEX_FILE);

function getToken(key, secret) {
  const url = 'https://aip.baidubce.com/oauth/2.0/token?grant_type=client_credentials&client_id=' +
    encodeURIComponent(key) + '&client_secret=' + encodeURIComponent(secret);
  return new Promise(function (res, rej) {
    https.get(url, function (r) {
      let d = '';
      r.on('data', function (c) { d += c; });
      r.on('end', function () {
        try {
          const j = JSON.parse(d);
          if (!j.access_token) return rej(new Error(j.error_description || j.error || '获取 token 失败'));
          res(j.access_token);
        } catch (e) { rej(e); }
      });
    }).on('error', rej);
  });
}

function ocr(token, b64) {
  return new Promise(function (res, rej) {
    const body = 'image=' + encodeURIComponent(b64);
    const u = new URL('https://aip.baidubce.com/rest/2.0/ocr/v1/handwriting?access_token=' + token);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
    }, function (r) {
      let d = '';
      r.on('data', function (c) { d += c; });
      r.on('end', function () {
        try {
          const j = JSON.parse(d);
          if (j.error_code) return rej(new Error(j.error_msg || ('百度OCR错误 ' + j.error_code)));
          res((j.words_result || []).map(function (w) { return w.words; }).join('\n'));
        } catch (e) { rej(e); }
      });
    });
    req.on('error', rej);
    req.write(body);
    req.end();
  });
}

const server = http.createServer(function (req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  // OCR 代理
  if (req.url === '/ocr' && req.method === 'POST') {
    let d = '';
    req.on('data', function (c) { d += c; });
    req.on('end', function () {
      let p;
      try { p = JSON.parse(d); } catch (e) { res.statusCode = 400; return res.end(JSON.stringify({ error: '请求格式错误' })); }
      const key = (p && p.key) || ENV_KEY;
      const secret = (p && p.secret) || ENV_SECRET;
      const image = p && p.image;
      if (!key || !secret) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: '缺少 key/secret（请在服务端设 BAIDU_OCR_KEY/SECRET，或请求体携带）' }));
      }
      if (!image) { res.statusCode = 400; return res.end(JSON.stringify({ error: '缺少 image' })); }
      getToken(key, secret)
        .then(function (t) { return ocr(t, image); })
        .then(function (text) { res.end(JSON.stringify({ text: text })); })
        .catch(function (e) { res.statusCode = 502; res.end(JSON.stringify({ error: (e && e.message) || ('' + e) })); });
    });
    return;
  }

  // 可选静态托管：同目录存在 index.html 则返回（便于代理+工作台一体部署）
  if ((req.url === '/' || req.url === '' || req.url === '/index.html') && fs.existsSync(INDEX_PATH)) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(fs.readFileSync(INDEX_PATH));
  }

  // 健康检查
  if (req.url === '/' || req.url === '') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ ok: true, service: 'ceramic-ocr-proxy-public', port: PORT, hasEnvKey: !!ENV_KEY }));
  }

  res.statusCode = 404;
  res.end('not found');
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('陶瓷 OCR 公网代理已启动： http://0.0.0.0:' + PORT);
  console.log('服务端密钥：', ENV_KEY ? '已通过环境变量配置（前端无需传密钥）' : '未配置（需前端请求体携带 key/secret）');
  console.log('保持运行，工作台即可通过公网地址调用百度手写 OCR。');
});
