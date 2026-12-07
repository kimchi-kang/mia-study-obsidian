import { defineConfig } from "vitest/config";

// 테스트 범위를 tests/ 로 고정한다. .handoff/·.claude/ 같은 로컬 작업 폴더의 테스트가 섞이지 않게 한다.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,js}"],
  },
});
