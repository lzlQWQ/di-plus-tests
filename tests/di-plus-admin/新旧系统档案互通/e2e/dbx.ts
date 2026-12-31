/** @author lzl */
import { execFile } from 'node:child_process';

const targets = {
  diPlus: { name: '迪加测试库', host: '192.168.1.243', port: 3306, database: 'di_plus_coop_qa' },
  yizhi: { name: '衣智测试库', host: '192.168.1.243', port: 3308, database: 'cy' },
};
type Side = keyof typeof targets;
type Connection = { id: string; name: string; db_type: string; host: string; port: number; database: string };
type Rows = (string | null)[][];

// DBX 通过标准输入接收逐行 JSON-RPC。仅使用其保存的连接，不读取密码或转发原始错误。
function call<T>(name: 'dbx_list_connections' | 'dbx_query', args: object): Promise<T> {
  const messages = [
    { id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'di-plus-tests', version: '1.0.0' },
    } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name, arguments: args } },
  ];
  return new Promise((resolve, reject) => {
    const child = execFile('dbx-mcp', [], { windowsHide: true, timeout: 15000 }, (error, stdout) => {
      if (error) return reject(new Error(`DBX 启动或执行失败：${error.code ?? '超时'}`));
      try {
        const reply = stdout.trim().split('\n').map(line => JSON.parse(line)).find(x => x.id === 2);
        if (!reply?.result?.structuredContent || reply.result.isError) throw new Error();
        resolve(reply.result.structuredContent);
      } catch {
        reject(new Error(`DBX ${name} 未返回有效结果，请检查 DBX 服务与只读权限`));
      }
    });
    child.stdin!.on('error', () => reject(new Error('DBX 通信失败')));
    child.stdin!.end(messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n');
  });
}

async function query(side: Side, sql: string): Promise<Rows> {
  const target = targets[side];
  const { connections } = await call<{ connections: Connection[] }>('dbx_list_connections', {});
  const matches = connections.filter(c => c.name === target.name && c.db_type === 'mysql' &&
    c.host === target.host && c.port === target.port && (!c.database || c.database === target.database));
  if (matches.length !== 1 || !matches[0].id) throw new Error(`无法唯一确认 ${target.name} 的测试库地址`);
  const { result } = await call<{ result: { rows: Rows; truncated: boolean } }>('dbx_query', {
    connection_id: matches[0].id, database: target.database, sql, timeout_secs: 10, max_rows: 4,
  });
  if (result.truncated || !Array.isArray(result.rows)) throw new Error('DBX 查询结果不完整');
  return result.rows;
}

export async function checkDatabases() {
  // 衣智新增客户带启用状态，接收程序还会按业务操作核对新增与启停授权。
  const [[total, tables, columns, apps]] = await query('diPlus', `
    SELECT (SELECT COUNT(*) FROM customer_archive WHERE deleted=0),
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
        AND table_name IN ('archive_sync_link','archive_sync_receipt','archive_sync_action')),
      (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='customer_archive' AND column_name IN ('code','active_code')
        AND character_maximum_length=255), COUNT(*)
    FROM open_app a WHERE a.enabled=1 AND a.access_level='WRITE'
      AND EXISTS (SELECT 1 FROM open_endpoint e WHERE e.app_id=a.id
        AND e.route IN ('POST /openapi/archive-sync/apply','POST /admin/archive-sync/apply'))
      AND EXISTS (SELECT 1 FROM open_endpoint e WHERE e.app_id=a.id
        AND e.route IN ('GET /openapi/archive-sync/receipt','GET /admin/archive-sync/receipt'))
      AND EXISTS (SELECT 1 FROM open_endpoint e WHERE e.app_id=a.id
        AND e.route IN ('POST /openapi/customer','POST /admin/customer'))
      AND EXISTS (SELECT 1 FROM open_endpoint e WHERE e.app_id=a.id
        AND e.route IN ('PUT /openapi/customer/status','PUT /admin/customer/status'))`);
  const [[legacy, legacyTables]] = await query('yizhi', `
    SELECT (SELECT COUNT(*) FROM cy.ba_customer WHERE tenant_id=171), COUNT(*)
    FROM information_schema.tables WHERE table_schema=DATABASE()
      AND table_name IN ('archive_sync_link','archive_sync_receipt')`);
  return { diPlus: Number(total), yizhi: Number(legacy), authorizedApps: Number(apps),
    diPlusTables: Number(tables), customerCodeColumns: Number(columns), yizhiTables: Number(legacyTables) };
}

// DBX 已按主机、端口和库名选择连接，再抽查页面客户是否来自配对测试库。
export async function matchesTestCustomers(ids: string[], side: Side = 'diPlus') {
  if (!ids.length || ids.some(id => typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id))) return false;
  const source = side === 'yizhi' ? 'ba_customer WHERE tenant_id=171' : 'customer_archive WHERE deleted=0';
  const [[count]] = await query(side, 'SELECT COUNT(*) FROM ' + source + ' AND id IN (' + ids.join(',') + ')');
  return Number(count) === ids.length;
}

export async function customer(side: Side, code: string, name: string) {
  if (!/^[A-Za-z0-9]{1,255}$/.test(code) || !/^\p{Script=Han}{1,160}$/u.test(name)) {
    throw new Error('客户编码须为英文字母和数字，合成名称须为汉字');
  }
  const cy = side === 'yizhi';
  // 按库内规则查重，逐字核对原值；只返回主键和比较结果，避免泄露同码客户资料。
  const rows = await query(side, `
    SELECT CAST(c.id AS CHAR), CAST(c.code AS BINARY)=CAST('${code}' AS BINARY),
      CAST(c.name AS BINARY)=CAST('${name}' AS BINARY), l.source_key
    FROM ${cy ? 'ba_customer' : 'customer_archive'} c
    LEFT JOIN ${targets[side].database}.archive_sync_link l
      ON l.kind='customer_archive' AND l.local_key=CAST(c.id AS BINARY)
      AND l.local_scope='${cy ? '171' : 'di_plus'}' AND l.source_scope='${cy ? 'di_plus' : '171'}'
      AND l.source_system='${cy ? 'DIPLUS' : 'YIZHI'}'
    WHERE ${cy ? 'c.tenant_id=171' : 'c.deleted=0'} AND (c.code='${code}' OR c.name='${name}')
    LIMIT 3`);
  return rows.map(([id, codeMatch, nameMatch, sourceId]) => {
    if (!id || !/^\d+$/.test(id) || (sourceId !== null && !/^\d+$/.test(sourceId))) {
      throw new Error('客户编号或来源编号无效');
    }
    return { id, codeMatch: codeMatch === '1', nameMatch: nameMatch === '1', sourceId };
  });
}
