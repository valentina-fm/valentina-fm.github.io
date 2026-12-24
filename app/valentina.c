// Valentina FM: la app de un solo clic para Windows.
// Enciende la radio sin ventanas negras, abre el reproductor y vuelve a levantar la radio si se detiene.
#define COBJMACROS
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <stdio.h>
#include <wchar.h>

#define LARGO 1024
static wchar_t base[LARGO], radio[LARGO], exe[LARGO];
static HWND cartel;
static HANDLE grupo;

static BOOL existe(const wchar_t *r) { return GetFileAttributesW(r) != INVALID_FILE_ATTRIBUTES; }
static void unir(wchar_t *s, const wchar_t *a, const wchar_t *b) { _snwprintf(s, LARGO, L"%ls\\%ls", a, b); s[LARGO - 1] = 0; }
static int aviso(const wchar_t *t, UINT tipo) { return MessageBoxW(NULL, t, L"Valentina FM", tipo | MB_SETFOREGROUND); }

// ---------- Cartel "Encendiendo la radio" ----------
static LRESULT CALLBACK pintar(HWND v, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_PAINT) {
    PAINTSTRUCT p; HDC d = BeginPaint(v, &p); RECT r; GetClientRect(v, &r);
    HBRUSH fondo = CreateSolidBrush(RGB(14, 58, 50)), ambar = CreateSolidBrush(RGB(240, 166, 54));
    FillRect(d, &r, fondo);
    RECT raya = { 0, r.bottom - 8, r.right, r.bottom }; FillRect(d, &raya, ambar);
    SetBkMode(d, TRANSPARENT);
    HFONT grande = CreateFontW(-64, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
    HFONT chica = CreateFontW(-26, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
    HGDIOBJ antes = SelectObject(d, grande);
    SetTextColor(d, RGB(255, 255, 255));
    RECT a = { 0, 46, r.right, 130 }; DrawTextW(d, L"Valentina FM", -1, &a, DT_CENTER | DT_SINGLELINE);
    SelectObject(d, chica); SetTextColor(d, RGB(240, 166, 54));
    RECT b = { 0, 142, r.right, 190 }; DrawTextW(d, L"Encendiendo la radio…", -1, &b, DT_CENTER | DT_SINGLELINE);
    SelectObject(d, antes); DeleteObject(grande); DeleteObject(chica); DeleteObject(fondo); DeleteObject(ambar);
    EndPaint(v, &p); return 0;
  }
  if (m == WM_CLOSE) { ShowWindow(v, SW_HIDE); return 0; } // cerrar el cartel no apaga la radio
  return DefWindowProcW(v, m, w, l);
}
static void abrirCartel(HINSTANCE h) {
  WNDCLASSW c = { 0 };
  c.lpfnWndProc = pintar; c.hInstance = h; c.lpszClassName = L"ValentinaFM";
  c.hIcon = LoadIconW(h, MAKEINTRESOURCEW(1)); c.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW);
  RegisterClassW(&c);
  int an = 520, al = 230;
  cartel = CreateWindowExW(WS_EX_TOPMOST, L"ValentinaFM", L"Valentina FM", WS_POPUP,
    (GetSystemMetrics(SM_CXSCREEN) - an) / 2, (GetSystemMetrics(SM_CYSCREEN) - al) / 2, an, al, NULL, NULL, h, NULL);
  ShowWindow(cartel, SW_SHOWNORMAL); UpdateWindow(cartel);
}

// ---------- Ventana del reproductor ----------
static BOOL CALLBACK mirar(HWND v, LPARAM l) {
  wchar_t t[300];
  if (IsWindowVisible(v) && GetWindowTextW(v, t, 300) && (wcsstr(t, L"VLC") != NULL)) { *(HWND *)l = v; return FALSE; }
  return TRUE;
}
static HWND reproductor(void) { HWND v = NULL; EnumWindows(mirar, (LPARAM)&v); return v; }

// Espera sin congelar el cartel. Devuelve TRUE si el proceso terminó.
static BOOL esperar(HANDLE p, DWORD ms) {
  DWORD fin = GetTickCount() + ms;
  for (;;) {
    DWORD queda = ms == INFINITE ? 1000 : (LONG)(fin - GetTickCount()) > 0 ? fin - GetTickCount() : 0;
    if (cartel && queda > 300) queda = 300;
    DWORD q = MsgWaitForMultipleObjects(p ? 1 : 0, p ? &p : NULL, FALSE, queda, QS_ALLINPUT);
    if (p && q == WAIT_OBJECT_0) return TRUE;
    MSG m; while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); }
    if (cartel && reproductor()) { DestroyWindow(cartel); cartel = NULL; }
    if (ms != INFINITE && (LONG)(fin - GetTickCount()) <= 0) return FALSE;
  }
}

// ---------- Encendido ----------
static HANDLE encender(void) {
  wchar_t nodo[LARGO], orden[LARGO * 2];
  unir(nodo, radio, L"programas\\node.exe");
  _snwprintf(orden, LARGO * 2, L"\"%ls\" servidor.js --app", nodo);
  STARTUPINFOW s = { 0 }; PROCESS_INFORMATION p = { 0 }; s.cb = sizeof s;
  if (!CreateProcessW(nodo, orden, NULL, NULL, FALSE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, radio, &s, &p)) return NULL;
  // Todo lo que abra la radio va en un grupo: si ella o la app terminan, no queda nada suelto ni repetido.
  grupo = CreateJobObjectW(NULL, NULL);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION lim = { 0 }; lim.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(grupo, JobObjectExtendedLimitInformation, &lim, sizeof lim);
  AssignProcessToJobObject(grupo, p.hProcess);
  ResumeThread(p.hThread); CloseHandle(p.hThread);
  return p.hProcess;
}

// ---------- Primera vez ----------
static BOOL acceso(int lugar, const wchar_t *args) {
  wchar_t donde[MAX_PATH], enlace[LARGO];
  if (FAILED(SHGetFolderPathW(NULL, lugar | CSIDL_FLAG_CREATE, NULL, 0, donde))) return FALSE;
  unir(enlace, donde, L"Valentina FM.lnk");
  IShellLinkW *l = NULL; IPersistFile *f = NULL; BOOL bien = FALSE;
  if (FAILED(CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&l))) return FALSE;
  IShellLinkW_SetPath(l, exe); IShellLinkW_SetArguments(l, args); IShellLinkW_SetWorkingDirectory(l, base);
  IShellLinkW_SetIconLocation(l, exe, 0); IShellLinkW_SetDescription(l, L"Encender la radio Valentina FM");
  if (SUCCEEDED(IShellLinkW_QueryInterface(l, &IID_IPersistFile, (void **)&f))) { bien = SUCCEEDED(IPersistFile_Save(f, enlace, TRUE)); IPersistFile_Release(f); }
  IShellLinkW_Release(l);
  return bien;
}
static void ocultar(const wchar_t *texto) {
  wchar_t orden[LARGO]; wcsncpy(orden, texto, LARGO - 1); orden[LARGO - 1] = 0;
  STARTUPINFOW s = { 0 }; PROCESS_INFORMATION p = { 0 }; s.cb = sizeof s;
  if (CreateProcessW(NULL, orden, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &s, &p)) { WaitForSingleObject(p.hProcess, 8000); CloseHandle(p.hProcess); CloseHandle(p.hThread); }
}
static BOOL prepararPC(const wchar_t *marca) {
  if (aviso(L"Es la primera vez que se abre aquí. Voy a dejar este PC listo:\n\n"
            L"• Ícono \"Valentina FM\" en el escritorio\n"
            L"• La radio se enciende sola al entrar en Windows\n"
            L"• El PC no se suspende mientras esté enchufado\n\n¿Continuar?", MB_YESNO | MB_ICONQUESTION) != IDYES) return FALSE;
  BOOL icono = acceso(CSIDL_DESKTOPDIRECTORY, L""), inicio = acceso(CSIDL_STARTUP, L"/inicio");
  ocultar(L"powercfg /change standby-timeout-ac 0"); ocultar(L"powercfg /change hibernate-timeout-ac 0");
  if (!icono || !inicio) { aviso(L"No pude crear todos los accesos. La radio funciona igual: ábrela desde esta carpeta.", MB_ICONWARNING); return TRUE; }
  HANDLE a = CreateFileW(marca, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (a != INVALID_HANDLE_VALUE) { DWORD n; char u[LARGO * 3]; int k = WideCharToMultiByte(CP_UTF8, 0, exe, -1, u, sizeof u, NULL, NULL); WriteFile(a, u, k > 0 ? k - 1 : 0, &n, NULL); CloseHandle(a); }
  return TRUE;
}
// La marca guarda dónde estaba la app: si mueven la carpeta, los accesos se crean otra vez.
static BOOL preparado(const wchar_t *marca) {
  HANDLE a = CreateFileW(marca, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  if (a == INVALID_HANDLE_VALUE) return FALSE;
  char u[LARGO * 3], e[LARGO * 3]; DWORD n = 0; ReadFile(a, u, sizeof u - 1, &n, NULL); CloseHandle(a); u[n] = 0;
  WideCharToMultiByte(CP_UTF8, 0, exe, -1, e, sizeof e, NULL, NULL);
  return strcmp(u, e) == 0;
}
static DWORD WINAPI conectar(LPVOID x) {
  (void)x; Sleep(12000);
  if (aviso(L"La radio ya está encendida en este PC.\n\n¿Quieres conectarla ahora a internet para que la escuche todo el mundo?\n\n"
            L"Se hace una sola vez. Se abrirá el navegador para entrar en Tailscale, que es gratis para uso personal.", MB_YESNO | MB_ICONQUESTION) == IDYES)
    ShellExecuteW(NULL, L"open", L"Conectar a internet.bat", NULL, radio, SW_SHOWNORMAL);
  return 0;
}

int WINAPI wWinMain(HINSTANCE h, HINSTANCE nada, PWSTR args, int modo) {
  (void)nada; (void)modo;
  GetModuleFileNameW(NULL, exe, LARGO); wcscpy(base, exe); *wcsrchr(base, L'\\') = 0;
  unir(radio, base, L"radio");
  wchar_t r1[LARGO], r2[LARGO], marca[LARGO], musica[MAX_PATH], ruta[LARGO], *path;
  unir(r1, radio, L"servidor.js"); unir(r2, radio, L"programas\\node.exe"); unir(marca, radio, L"preparado.txt");
  if (!existe(r1) || !existe(r2)) {
    aviso(L"No encuentro la carpeta \"radio\" junto a esta app.\n\nSi abriste el ZIP sin extraerlo: ciérralo, haz clic derecho en el ZIP, elige \"Extraer todo\" y abre la app desde la carpeta extraída.", MB_ICONWARNING);
    return 1;
  }
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_MYMUSIC, NULL, 0, musica))) SetEnvironmentVariableW(L"RADIO_MUSICA", musica); // aunque la hayan movido a otro disco
  unir(ruta, radio, L"programas");
  path = calloc(40000, sizeof *path);
  wcscpy(path, ruta); wcscat(path, L";"); GetEnvironmentVariableW(L"PATH", path + wcslen(path), 32767); SetEnvironmentVariableW(L"PATH", path);

  BOOL alEntrar = wcsstr(args, L"/inicio") != NULL, primera = !alEntrar && !preparado(marca);
  if (primera) primera = prepararPC(marca);
  abrirCartel(h);
  for (BOOL yaAviso = FALSE;;) {
    HANDLE p = encender();
    if (!p) { if (cartel) DestroyWindow(cartel); aviso(L"No se pudo encender la radio. Si el antivirus la bloqueó, permítela y abre la app otra vez.", MB_ICONERROR); return 1; }
    if (primera && !yaAviso) { CloseHandle(CreateThread(NULL, 0, conectar, NULL, 0, NULL)); yaAviso = TRUE; }
    if (!esperar(p, 25000)) { if (cartel) { DestroyWindow(cartel); cartel = NULL; } esperar(p, INFINITE); }
    DWORD codigo = 1; GetExitCodeProcess(p, &codigo); CloseHandle(p);
    if (grupo) { TerminateJobObject(grupo, 1); CloseHandle(grupo); grupo = NULL; }
    if (codigo == 5) { // ya estaba encendida: trae el reproductor al frente
      for (int i = 0; i < 40 && !reproductor(); i++) esperar(NULL, 300);
      HWND v = reproductor(); if (v) { if (IsIconic(v)) ShowWindow(v, SW_RESTORE); SetForegroundWindow(v); }
      return 0;
    }
    if (codigo == 4) return 0; // la apagaron desde el panel
    if (codigo == 3) {
      if (cartel) DestroyWindow(cartel);
      aviso(L"La radio no pudo encenderse porque otro programa ocupa su lugar.\n\nReinicia el PC y abre la app otra vez. Si sigue igual, mira el archivo radio.log de la carpeta \"radio\".", MB_ICONERROR);
      return 1;
    }
    esperar(NULL, 5000); // se detuvo sola: se enciende otra vez
  }
}
