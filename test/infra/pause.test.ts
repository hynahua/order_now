import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { DEFAULT_REGION } from '../../infra/lib/config.ts';
import { OrderNowStack } from '../../infra/lib/order-now-stack.ts';
import { OUR_FUNCTIONS } from '../../scripts/pause.ts';

describe('npm run pause 关哪些 Lambda', () => {
  const t = Template.fromStack(new OrderNowStack(new App(), 'order-now-pause', { stage: 'pause', env: { region: DEFAULT_REGION } }));
  const ids = Object.keys(t.findResources('AWS::Lambda::Function'));
  it('9 个业务 Lambda 全关，其余都是 CDK 内部的', () => {
    const ours = ids.filter((id) => OUR_FUNCTIONS.test(id));
    assert.equal(ours.length, 9, ours.join(', '));
    for (const id of ids.filter((x) => !OUR_FUNCTIONS.test(x))) assert.match(id, /^(Custom|BucketNotifications|AWS)/);
  });
  it('不碰 CDK 部署时用的内部 Lambda', () => {
    const internal = ids.filter((id) => /^(Custom|BucketNotifications|AWS)/.test(id));
    assert.ok(internal.length > 0);
    for (const id of internal) assert.equal(OUR_FUNCTIONS.test(id), false, id);
  });
});
