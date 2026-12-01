fn main() {
    println!("cargo:rerun-if-changed=windows/nekko-setup.rc");
    println!("cargo:rerun-if-changed=windows/nekko-setup.manifest");
    println!("cargo:rerun-if-changed=../../apps/desktop/build/icon.ico");
    #[cfg(windows)]
    embed_resource::compile("windows/nekko-setup.rc", embed_resource::NONE)
        .manifest_required()
        .expect("embedding the setup icon and manifest");
}
