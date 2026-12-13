import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseStripeSecret } from '../../src/payments/config.ts';
import { signForTest, toForm, verifyStripeSignature } from '../../src/payments/stripe.ts';

const SECRET = 'whsec_test123';
const BODY = '{"id":"evt_1","type":"checkout.session.completed"}';
const T = 1_800_000_000;

describe('verifyStripeSignature', () => {
  it('Stripe 签的通知验证通过', () => {
    assert.equal(verifyStripeSignature(BODY, signForTest(BODY, SECRET, T), SECRET, T + 10), true);
  });
  it('请求体被改过一个字就不通过', () => {
    assert.equal(verifyStripeSignature(BODY.replace('1', '2'), signForTest(BODY, SECRET, T), SECRET, T), false);
  });
  it('密钥不对不通过', () => {
    assert.equal(verifyStripeSignature(BODY, signForTest(BODY, 'whsec_other', T), SECRET, T), false);
  });
  it('超过 5 分钟的旧通知不收（防重放）', () => {
    assert.equal(verifyStripeSignature(BODY, signForTest(BODY, SECRET, T), SECRET, T + 301), false);
  });
  it('没有签名头、格式乱的不通过', () => {
    assert.equal(verifyStripeSignature(BODY, undefined, SECRET, T), false);
    assert.equal(verifyStripeSignature(BODY, 'garbage', SECRET, T), false);
    assert.equal(verifyStripeSignature(BODY, `t=${T},v1=abcd`, SECRET, T), false);
  });
  it('多个 v1 签名里有一个对就行（Stripe 换密钥期间会这样）', () => {
    const good = signForTest(BODY, SECRET, T).split(',')[1];
    assert.equal(verifyStripeSignature(BODY, `t=${T},v1=${'0'.repeat(64)},${good}`, SECRET, T), true);
  });
});

describe('toForm', () => {
  it('嵌套对象和数组按 Stripe 的格式编码', () => {
    const form = toForm({ mode: 'payment', line_items: [{ quantity: 1, price_data: { unit_amount: 700 } }], metadata: { orderId: 'a b' } });
    assert.deepEqual(form, [
      'mode=payment',
      `${encodeURIComponent('line_items[0][quantity]')}=1`,
      `${encodeURIComponent('line_items[0][price_data][unit_amount]')}=700`,
      `${encodeURIComponent('metadata[orderId]')}=a%20b`,
    ]);
  });
  it('简单数组', () => {
    assert.deepEqual(toForm({ e: ['x', 'y'] }), [`${encodeURIComponent('e[0]')}=x`, `${encodeURIComponent('e[1]')}=y`]);
  });
});

describe('parseStripeSecret', () => {
  it('部署时的占位值当作没配置', () => {
    assert.equal(parseStripeSecret('random-placeholder-value'), undefined);
    assert.equal(parseStripeSecret(undefined), undefined);
  });
  it('setup 脚本写入的 JSON 能读出来', () => {
    assert.deepEqual(parseStripeSecret('{"secretKey":"sk_test_1","webhookSecret":"whsec_2"}'), {
      secretKey: 'sk_test_1',
      webhookSecret: 'whsec_2',
    });
  });
  it('缺 webhook 密钥也当没配置', () => {
    assert.equal(parseStripeSecret('{"secretKey":"sk_test_1"}'), undefined);
  });
});
