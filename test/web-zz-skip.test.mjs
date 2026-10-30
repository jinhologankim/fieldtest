// FT-79-B 검증용 임시 파일 (#79): CI 브라우저 단계가 skip 하나에도 빨갛게 되는지 본다. 다음 커밋에서 지운다.
import { test } from "node:test";

test("FT-79-B deliberate skip", (t) => {
  t.skip("FT-79-B: 일부러 skip");
});
