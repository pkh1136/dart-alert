# DART 공시 알림

관심 회사를 등록해 두면 DART에 새 공시가 올라올 때 브라우저 알림을 띄워 주는 페이지입니다.

- GitHub Actions가 약 10분마다 [OpenDART](https://opendart.fss.or.kr) API로 최근 14일치 공시와 상장사 목록을 받아 GitHub Pages에 배포합니다.
- 페이지는 그 데이터를 주기적으로 다시 읽어, 관심 회사의 새 공시가 생기면 알림을 띄웁니다.
- 관심 회사·키워드·읽음 상태는 각자의 브라우저(localStorage)에만 저장됩니다.

## 설정

저장소 **Settings → Secrets and variables → Actions**에 `DART_API_KEY`(OpenDART 인증키)를 등록해야 합니다.
