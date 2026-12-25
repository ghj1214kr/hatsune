-- 예전 버전은 일부 파일의 연도를 읽지 못하고 0으로 저장했다. 수정 시각을 비워 두면 다음 갱신 때 다시 읽는다.
UPDATE library SET mtime = NULL WHERE COALESCE(year, 0) = 0;
