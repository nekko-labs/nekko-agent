// Source contracts only: native XCTest still has to compile and execute these checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const relay = fs.readFileSync(new URL('../UITests/LiveRelayTests.swift', import.meta.url), 'utf8');
const security = fs.readFileSync(new URL('../UITests/SecurityEvidenceTests.swift', import.meta.url), 'utf8');
const fixture = fs.readFileSync(new URL('../App/Views/SecurityEvidenceFixture.swift', import.meta.url), 'utf8');

function notificationContract(source) {
  const start = source.indexOf('let test = app.buttons["settings.notify.test"]');
  const end = source.indexOf('let bannerShot =', start);
  assert.ok(start >= 0 && end > start, 'the actual notification journey is present');
  const body = source.slice(start, end);
  assert.match(body, /let deadline = Date\(\)\.addingTimeInterval\(20\)/);
  assert.match(body, /XCTWaiter\.wait\(for: \[enabled\], timeout: busyWait\)/);
  assert.ok(body.indexOf('XCTWaiter.wait') < body.indexOf('test.tap()'));
  assert.match(body, /RunLoop\.current\.run\(until: Date\(\)\.addingTimeInterval\(0\.5\)\)/);
  assert.match(body, /XCTAssertTrue\(result\.exists, "the test reports which path it took"\)/);
  assert.match(body, /XCTAssertTrue\(result\.label\.contains\("shown by the app"\), result\.label\)/);
  assert.match(body, /XCTAssertTrue\(banner\.waitForExistence\(timeout: 10\)/);
}

function securityContract(source) {
  const start = source.indexOf('func testAlwaysAllowFromTheLockScreenOrANotificationEvidence()');
  const end = source.indexOf('private func attach', start);
  assert.ok(start >= 0 && end > start, 'the actual signed-action journey is present');
  const body = source.slice(start, end);
  assert.ok(body.includes('["Release notes needs you", "Wants to use slack: post_message"]'));
  assert.ok(body.includes('card.descendants(matching: .any).matching(NSPredicate('));
  assert.ok(body.includes('label CONTAINS %@'));
  assert.ok(body.includes('XCTAssertTrue(line.exists'));
  assert.ok(body.includes('XCTAssertTrue(card.staticTexts["Open"].exists'));
  assert.ok(body.includes('XCTAssertFalse(card.staticTexts["Allow"].exists'));
  assert.ok(body.includes('XCTAssertFalse(card.staticTexts["Review"].exists'));
  assert.ok(body.includes('XCTAssertFalse(card.staticTexts["Always allow"].exists'));
  assert.ok(body.includes('XCTAssertFalse(card.buttons["approval.alwaysAllow"].exists'));
  assert.ok(body.includes('XCTAssertTrue(ran, "the link ran the card\'s own Always allow")'));
  assert.ok(body.includes('XCTAssertTrue(waiting.exists, "a refused save approves nothing: the call still waits")'));
}

test('the native notification journey keeps its original bounded result contract', () => {
  notificationContract(relay);
});

test('a longer deadline cannot silently replace the notification contract', () => {
  for (const budget of ['120', 'computerWait']) {
    assert.throws(() => notificationContract(relay.replace(
      'let deadline = Date().addingTimeInterval(20)',
      `let deadline = Date().addingTimeInterval(${budget})`)));
  }
});

test('online readiness, yielding poll, actual result and visible banner remain required', () => {
  for (const required of [
    'XCTWaiter.wait(for: [enabled], timeout: busyWait)',
    'RunLoop.current.run(until: Date().addingTimeInterval(0.5))',
    'XCTAssertTrue(result.exists, "the test reports which path it took")',
    'XCTAssertTrue(result.label.contains("shown by the app"), result.label)',
    'XCTAssertTrue(banner.waitForExistence(timeout: 10)',
  ]) {
    assert.ok(relay.includes(required), required);
    assert.throws(() => notificationContract(relay.replace(required, '// removed')));
  }
});

test('the card evidence checks its headline and handoff, not only container presence', () => {
  securityContract(security);
  for (const required of ['"Release notes needs you"', 'XCTAssertTrue(line.exists',
    'XCTAssertTrue(card.staticTexts["Open"].exists', 'XCTAssertFalse(card.staticTexts["Allow"].exists']) {
    assert.throws(() => securityContract(security.replace(required, '// removed')));
  }
});

test('dashboard evidence retains signed-link execution and refused-save safety checks', () => {
  for (const required of [
    'XCTAssertTrue(ran, "the link ran the card\'s own Always allow")',
    'XCTAssertTrue(waiting.exists, "a refused save approves nothing: the call still waits")',
    'XCTAssertFalse(card.staticTexts["Always allow"].exists',
    'XCTAssertFalse(card.buttons["approval.alwaysAllow"].exists',
  ]) {
    assert.throws(() => securityContract(security.replace(required, '// removed')));
  }
});

function containerContract(view, journey) {
  assert.match(view, /\.accessibilityElement\(children: \.contain\)\s*\.accessibilityIdentifier\("securityEvidence\.card"\)/);
  assert.ok(journey.includes('let card = app.otherElements["securityEvidence.card"]'));
  assert.ok(journey.includes('XCTAttachment(string: app.debugDescription)'));
  assert.ok(journey.includes('hierarchy.name = "always-allow-from-outside-ax"'));
  assert.ok(journey.includes('hierarchy.lifetime = .keepAlways'));
  securityContract(journey);
}

test('the DEBUG dashboard has a contained, queryable hierarchy without hiding its children', () => {
  containerContract(fixture, security);
  for (const children of ['combine', 'ignore']) {
    assert.throws(() => containerContract(fixture.replace('children: .contain', 'children: .' + children), security));
  }
  for (const required of ['let card = app.otherElements["securityEvidence.card"]',
    'XCTAttachment(string: app.debugDescription)', 'hierarchy.lifetime = .keepAlways']) {
    assert.throws(() => containerContract(fixture, security.replace(required, '// removed')));
  }
});
