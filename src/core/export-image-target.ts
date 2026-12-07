// PDF·Word 내보내기가 함께 쓰는 외부 이미지 판정. 무거운 내보내기 모듈과 분리해 시작 번들에 끌려오지 않게 한다.
const externalTarget = /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/iu;

/** 내보내기에서 읽지 않을 외부 이미지 링크(URL 스킴, //·\\ 네트워크 경로)인지. 퍼센트 인코딩과 앞뒤 공백도 따진다. */
export function isExternalExportImage(target: string): boolean {
  if (externalTarget.test(target.trim())) return true;
  try { return externalTarget.test(decodeURIComponent(target).trim()); }
  catch (error) { if (error instanceof URIError) return false; throw error; }
}
