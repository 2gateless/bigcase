// 마우스 우클릭 컨텍스트 메뉴("빅케이스에서 검색")를 관리하는 백그라운드 서비스 워커

const MENU_ID = "search-bigcase";
const BIGCASE_SEARCH_URL = "https://bigcase.ai/search/case?q=";
const CASE_NUMBER_PATTERN = /(?<!\d)(\d{2,4})\s*([가-힣]{1,4})\s*(\d{1,7})(?!\d)/;

/**
 * 문자열에서 판례 사건번호를 추출해 공백을 제거합니다.
 * @param {string} text
 * @returns {string|null}
 */
function extractCaseNumber(text) {
  if (!text) return null;
  const match = text.match(CASE_NUMBER_PATTERN);
  if (!match) return null;
  return `${match[1]}${match[2]}${match[3]}`;
}

/**
 * 우클릭 메뉴를 등록합니다.
 */
function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "빅케이스에서 검색",
      contexts: ["selection", "link"]
    });
  });
}

// 확장프로그램 설치 및 업데이트 시 메뉴 생성
chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
});

// 우클릭 메뉴 클릭 시 빅케이스 검색 결과를 새 탭으로 열기
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== MENU_ID) return;

  let query = null;

  // 1. 선택한 텍스트가 있는 경우 사건번호 우선 추출, 없으면 선택 텍스트 그대로 검색
  if (info.selectionText) {
    const trimmed = info.selectionText.trim();
    query = extractCaseNumber(trimmed) || trimmed;
  }

  // 2. 선택 텍스트가 없고 링크 위에서 우클릭한 경우 URL에서 사건번호 추출
  if (!query && info.linkUrl) {
    try {
      query = extractCaseNumber(decodeURIComponent(info.linkUrl));
    } catch {
      query = extractCaseNumber(info.linkUrl);
    }
  }

  if (!query) return;

  const targetUrl = `${BIGCASE_SEARCH_URL}${encodeURIComponent(query)}`;
  chrome.tabs.create({ url: targetUrl });
});

// 콘텐츠 스크립트에서 사건번호 검색 요청이 오면 새 탭으로 열기 (팝업 차단 우회)
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.action !== "openBigCase" || !message.query) {
    return;
  }

  const targetUrl = `${BIGCASE_SEARCH_URL}${encodeURIComponent(message.query)}`;
  chrome.tabs.create({ url: targetUrl }, () => {
    sendResponse({ ok: true });
  });

  return true;
});
