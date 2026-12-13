import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileForPath, siteConfig } from '../../src/site/handler.ts';

describe('网页 Lambda', () => {
  it('根路径返回 index.html，其他页面按文件名', () => {
    assert.equal(fileForPath('/'), 'index.html');
    assert.equal(fileForPath('/kitchen.html'), 'kitchen.html');
    assert.equal(fileForPath('/app.js'), 'app.js');
  });

  it('只认 web/ 里的简单文件名，挡掉 ../ 之类', () => {
    assert.equal(fileForPath('/../package.json'), undefined);
    assert.equal(fileForPath('/%2e%2e/secret.js'), undefined);
    assert.equal(fileForPath('/index.ts'), undefined);
    assert.equal(fileForPath('/a/b.js'), undefined);
  });

  it('config.json 从环境变量生成', () => {
    assert.deepEqual(siteConfig({ AWS_REGION: 'ap-southeast-2', USER_POOL_CLIENT_ID: 'c1', WS_URL: 'wss://x' }), {
      region: 'ap-southeast-2',
      userPoolClientId: 'c1',
      wsUrl: 'wss://x',
    });
  });
});
