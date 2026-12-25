fn main() {
    // 마이그레이션은 컴파일할 때 포함되므로 SQL만 바뀌어도 다시 빌드해야 한다.
    println!("cargo:rerun-if-changed=migrations");
    tauri_build::build()
}
