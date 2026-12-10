import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { DEFAULT_REGION } from '../../infra/lib/config.ts';
import { OrderNowStack } from '../../infra/lib/order-now-stack.ts';

function synth(stage = 'dev') {
  const app = new App();
  const stack = new OrderNowStack(app, `order-now-${stage}`, {
    stage,
    env: { region: DEFAULT_REGION },
  });
  return { stack, template: Template.fromStack(stack) };
}

describe('OrderNowStack', () => {
  it('部署到悉尼区域', () => {
    const { stack } = synth();
    assert.equal(stack.region, 'ap-southeast-2');
  });

  it('只有一个 SSM 参数，名字带项目名和环境', () => {
    const { template } = synth('dev');
    template.resourceCountIs('AWS::SSM::Parameter', 1);
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/order-now/dev/stage',
      Type: 'String',
      Value: 'dev',
    });
  });

  it('资源打上 Project 和 Stage 标签', () => {
    const { template } = synth('dev');
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Tags: { Project: 'order-now', Stage: 'dev' },
    });
  });

  it('换环境名时参数名跟着变', () => {
    const { template } = synth('test');
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/order-now/test/stage',
    });
  });
});
