// FT-79-B 검증용 임시 파일 (#79): CI 브라우저 단계가 실패한 테스트에 빨갛게 되는지 본다. 다음 커밋에서 지운다.
// 다른 web-* 테스트처럼 web/dist가 없으면 skip하므로, 빌드 전 npm test가 아니라 빌드 뒤 브라우저 단계에서만 실패한다.
import { existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;

test("FT-79-B deliberate failure", { skip: !existsSync(DIST) && "web/dist가 없다" }, () => {
  assert.fail("FT-79-B: 일부러 실패");
});
