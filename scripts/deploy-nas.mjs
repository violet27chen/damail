#!/usr/bin/env node
/**
 * NAS 自托管 runner 部署脚本（替代写死 /vol1/... 路径的旧步骤）。
 *
 * 背景：runner 运行在容器里，看不到 NAS 宿主机的 /vol1/1000/docker/damail 目录，
 * 但能访问 Docker（本脚本通过 /var/run/docker.sock 或 DOCKER_HOST 调用 Docker API）。
 * 做法：本地构建镜像后，直接读取正在运行的 app 容器完整 inspect 配置克隆出新容器，
 * 无需宿主机的 compose 文件或 .env，MASTER_KEY / 挂载 / 端口 / 网络均原样保留；
 * 启动后做健康检查，失败自动回滚到旧容器。
 */
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const IMAGE_TAG = process.env.DAMAIL_IMAGE || 'ghcr.io/violet27chen/damail:latest';

function dockerRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {};
    let req;
    const dockerHost = process.env.DOCKER_HOST || '';
    if (dockerHost.startsWith('tcp://')) {
      const u = new URL(dockerHost);
      req = http.request({ host: u.hostname, port: Number(u.port || 2375), method, path: apiPath, headers, timeout: 60000 }, (res) => {
        collect(res, resolve, reject);
      });
    } else {
      const socketPath = dockerHost.startsWith('unix://') ? dockerHost.slice(7) : '/var/run/docker.sock';
      req = http.request({ socketPath, method, path: apiPath, headers, timeout: 120000 }, (res) => {
        collect(res, resolve, reject);
      });
    }
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Docker API request timed out: ' + method + ' ' + apiPath)));
    if (payload) req.write(payload);
    req.end();
  });
}

function collect(res, resolve, reject) {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    if (res.statusCode && res.statusCode >= 400) {
      reject(new Error(`Docker API ${res.statusCode}: ${text.slice(0, 500)}`));
      return;
    }
    try {
      resolve(text ? JSON.parse(text) : null);
    } catch {
      resolve(text);
    }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findAppContainer() {
  const list = await dockerRequest('GET', '/containers/json?all=1');
  const matches = list.filter((c) => {
    const labels = c.Labels || {};
    const svc = labels['com.docker.compose.service'] || '';
    const proj = labels['com.docker.compose.project'] || '';
    const names = (c.Names || []).join(' ');
    const img = c.Image || '';
    if (svc && svc !== 'app') return false;
    if (svc === 'app' && (proj.toLowerCase().includes('damail') || names.toLowerCase().includes('damail') || img.toLowerCase().includes('damail'))) {
      return true;
    }
    return !svc && /damail/i.test(names) && !/postgres|pgvector|db|redis/i.test(names) && /damail/i.test(img);
  });
  if (!matches.length) {
    const summary = list.map((c) => `${(c.Names || [])[0]} (svc=${c.Labels?.['com.docker.compose.service'] || '-'}, image=${c.Image})`).join('\n');
    throw new Error('未找到正在运行的 damail app 容器。当前容器列表：\n' + summary);
  }
  // 优先正在运行的容器
  matches.sort((a, b) => (a.State === 'running' ? 0 : 1) - (b.State === 'running' ? 0 : 1));
  return matches[0];
}

function buildCreateBody(inspect, imageId, shortOldId) {
  const c = inspect.Config || {};
  const hc = { ...(inspect.HostConfig || {}) };
  // Mounts 是规范挂载描述；清掉 Binds 避免同一挂载目标重复冲突
  const cleanMounts = (hc.Mounts || []).map((m) => {
    const out = { Type: m.Type, Source: m.Type === 'volume' ? m.Name || m.Source : m.Source, Target: m.Target };
    if (m.ReadOnly !== undefined) out.ReadOnly = m.ReadOnly;
    if (m.BindOptions) out.BindOptions = m.BindOptions;
    if (m.VolumeOptions) out.VolumeOptions = m.VolumeOptions;
    return out;
  });
  hc.Mounts = cleanMounts.length ? cleanMounts : undefined;
  if (!cleanMounts.length) delete hc.Mounts;
  hc.Binds = undefined;
  delete hc.Binds;
  delete hc.ContainerIDFile;
  hc.AutoRemove = false;

  const config = {
    User: c.User,
    ExposedPorts: c.ExposedPorts,
    Env: c.Env,
    Cmd: c.Cmd,
    Entrypoint: c.Entrypoint,
    Image: imageId,
    Volumes: c.Volumes,
    WorkingDir: c.WorkingDir,
    Labels: c.Labels,
    StopSignal: c.StopSignal,
    StopTimeout: c.StopTimeout,
    Shell: c.Shell,
    Healthcheck: c.Healthcheck,
    HostConfig: hc,
    NetworkingConfig: {
      EndpointsConfig: Object.fromEntries(
        Object.entries(inspect.NetworkSettings?.Networks || {}).map(([netName, ep]) => [
          netName,
          { Aliases: (ep.Aliases || []).filter((a) => a !== shortOldId && a !== inspect.Id.slice(0, 12)) },
        ]),
      ),
    },
  };
  if (c.Hostname && c.Hostname !== inspect.Id.slice(0, 12)) config.Hostname = c.Hostname;
  return config;
}

async function waitHealthy(id, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ins = await dockerRequest('GET', `/containers/${id}/json`);
    const st = ins.State || {};
    if (st.Status === 'exited' || st.Status === 'dead') {
      const logs = await dockerRequest('GET', `/containers/${id}/logs?stdout=1&stderr=1&tail=50`).catch(() => '');
      throw new Error(`新容器提前退出 (${st.ExitCode})。最后日志：\n${String(logs).slice(-2000)}`);
    }
    const health = st.Health?.Status;
    if (st.Running && (!health || health === 'healthy')) return true;
    await sleep(2000);
  }
  throw new Error('新容器健康检查超时');
}

async function main() {
  const target = await findAppContainer();
  console.log(`目标容器：${(target.Names || [])[0]} id=${target.Id.slice(0, 12)} state=${target.State}`);

  console.log(`开始构建镜像 ${IMAGE_TAG} ...`);
  execFileSync('docker', ['build', '-t', IMAGE_TAG, '.'], { stdio: 'inherit' });

  const imageInspect = await dockerRequest('GET', `/images/${encodeURIComponent(IMAGE_TAG)}/json`);
  const imageId = imageInspect.Id;
  console.log(`构建完成，镜像 ID：${imageId}`);

  const inspect = await dockerRequest('GET', `/containers/${target.Id}/json`);
  const origName = (inspect.Name || target.Names[0]).replace(/^\//, '');
  const shortId = inspect.Id.slice(0, 12);
  const ts = Date.now();
  const prevName = `${origName}_prev_${ts}`;
  const tmpName = `${origName}_next_${ts}`;

  // 1. 先创建好新容器（未启动，端口不会冲突）
  const createBody = buildCreateBody(inspect, imageId, shortId);
  const created = await dockerRequest('POST', `/containers/create?name=${encodeURIComponent(tmpName)}`, createBody);
  console.log(`新容器已创建：${created.Id.slice(0, 12)}`);

  let renamedOld = false;
  let startedNew = false;
  try {
    // 2. 停旧容器并改名让位
    await dockerRequest('POST', `/containers/${inspect.Id}/stop?t=15`);
    await dockerRequest('POST', `/containers/${inspect.Id}/rename?name=${encodeURIComponent(prevName)}`);
    renamedOld = true;
    await dockerRequest('POST', `/containers/${created.Id}/rename?name=${encodeURIComponent(origName)}`);
    await dockerRequest('POST', `/containers/${created.Id}/start`);
    startedNew = true;
    await waitHealthy(created.Id, 90000);
    console.log('新容器已通过健康检查，清理旧容器。');
    await dockerRequest('DELETE', `/containers/${inspect.Id}?force=1`).catch((e) => console.warn('清理旧容器失败（不影响运行）:', e.message));
  } catch (err) {
    console.error('部署失败，执行自动回滚：', err.message);
    if (startedNew || created?.Id) {
      await dockerRequest('POST', `/containers/${created.Id}/stop?t=5`).catch(() => {});
      await dockerRequest('DELETE', `/containers/${created.Id}?force=1`).catch(() => {});
    }
    if (renamedOld) {
      await dockerRequest('POST', `/containers/${inspect.Id}/rename?name=${encodeURIComponent(origName)}`).catch(() => {});
    }
    await dockerRequest('POST', `/containers/${inspect.Id}/start`).catch((e) => console.error('回滚启动旧容器失败:', e.message));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
