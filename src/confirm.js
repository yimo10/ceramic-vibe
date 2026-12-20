// [v54] Shared generic confirm dialog. Cancel on the left, primary OK on the right
// (matches the usual finger habit). The dialog markup (#confirmDlg) lives in each HTML page.
export function askConfirm(msg) {
  const dlg = document.getElementById('confirmDlg');
  document.getElementById('confirmMsg').textContent = msg;
  const no = document.getElementById('confirmNo');
  const yes = document.getElementById('confirmYes');
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); resolve(v); };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    dlg.addEventListener('cancel', () => resolve(false), { once: true });
    dlg.showModal();
  });
}
//（注：内容由AI生成）
