import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { shortDeviceName, localSystemName, parseNbtstatName } from '../lib/device-name.js';

test('shortDeviceName：规范化主机名（去域名后缀、控制字符、限长，拒绝 IP / localhost）', () => {
  assert.equal(shortDeviceName('DESKTOP-ABC123'), 'DESKTOP-ABC123');
  assert.equal(shortDeviceName('DESKTOP-ABC123.local'), 'DESKTOP-ABC123');
  assert.equal(shortDeviceName('my-pc.home.lan.'), 'my-pc');
  assert.equal(shortDeviceName('  MY   PC  '), 'MY PC');
  assert.equal(shortDeviceName('192.168.1.5'), '');
  assert.equal(shortDeviceName('fe80::1'), '');
  assert.equal(shortDeviceName('localhost'), '');
  assert.equal(shortDeviceName(''), '');
  assert.equal(Array.from(shortDeviceName('a'.repeat(40) + '.lan')).length, 24);
});

test('parseNbtstatName：从 nbtstat -A 输出解析 NetBIOS 计算机名', () => {
  const sample = [
    '',
    'NetBIOS Remote Machine Name Table',
    '',
    '       Name               Type         Status',
    '    ---------------------------------------------',
    '    DESKTOP-9F3K2LM<00>  UNIQUE      Registered',
    '    WORKGROUP      <00>  GROUP       Registered',
    '    DESKTOP-9F3K2LM<20>  UNIQUE      Registered',
    '    PC-01           <00>  UNIQUE      Registered',
    '',
  ].join('\r\n');
  assert.equal(parseNbtstatName(sample), 'DESKTOP-9F3K2LM');
  assert.equal(parseNbtstatName(''), '');
  assert.equal(parseNbtstatName('no matches here'), '');
  assert.equal(parseNbtstatName('    PC-01           <00>  UNIQUE      Registered'), 'PC-01');
});

test('localSystemName：返回本机系统计算机名（规范化）', () => {
  const expected = shortDeviceName(os.hostname()) || '主机';
  assert.equal(localSystemName(), expected);
});
