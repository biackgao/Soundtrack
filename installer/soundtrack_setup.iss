[Setup]
AppId={{F0EE268A-2CDF-48B5-9054-E16CA6289DD7}
AppName=声轨
AppVersion=1.6.0
AppVerName=声轨 1.6.0
AppPublisher=Soundtrack
DefaultDirName={localappdata}\Programs\Soundtrack
DefaultGroupName=声轨
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
MinVersion=10.0.19045
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=1.6.0声轨
SetupIconFile=..\soundtrack.ico
UninstallDisplayIcon={app}\声轨.exe
VersionInfoDescription=Soundtrack Windows Setup
VersionInfoVersion=1.6.0.0
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
LicenseFile=payload-share\licenses\musicdl-LICENSE.txt

[Languages]
Name: "zh"; MessagesFile: "ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "portabledata"; Description: "将歌单、缓存、字体与下载保存在安装目录（不占用 C 盘；老版本升级保留原 C 盘数据请勿勾选）"; GroupDescription: "数据存放位置："; Flags: unchecked

[Files]
Source: "payload-share\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy

[Icons]
Name: "{autoprograms}\声轨"; Filename: "{app}\声轨.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\声轨"; Filename: "{app}\声轨.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\声轨.exe"; Description: "{cm:LaunchProgram,声轨}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\musicdl"
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\musicdl-2.14.2.dist-info"
Type: files; Name: "{app}\soundtrack-ui\app.js"
Type: files; Name: "{app}\soundtrack-ui\index.html"
Type: files; Name: "{app}\soundtrack-ui\style.css"
Type: filesandordirs; Name: "{app}\source\examples\claudeai-modern-web-music-player"
Type: dirifempty; Name: "{app}\source\examples"
Type: dirifempty; Name: "{app}\source"

[Code]
const
  RuntimeClient = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function RegisteredRuntime(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, RuntimeClient, 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

var
  PortableTaskInitialized: Boolean;

procedure CurPageChanged(CurPageID: Integer);
var
  Index: Integer;
  LegacyProfile: String;
begin
  if (CurPageID <> wpSelectTasks) or PortableTaskInitialized then Exit;
  PortableTaskInitialized := True;
  LegacyProfile := ExpandConstant('{localappdata}\Soundtrack\WebView2');
  if not DirExists(LegacyProfile) then
  begin
    for Index := 0 to WizardForm.TasksList.Items.Count - 1 do
    begin
      if Pos('不占用 C 盘', WizardForm.TasksList.Items[Index]) > 0 then
      begin
        WizardForm.TasksList.Checked[Index] := True;
        Break;
      end;
    end;
  end;
end;

procedure CurStepChanged(Step: TSetupStep);
var
  ExitCode: Integer;
  Reason, Runner, Arguments, FailureLog: String;
  ErrorText: AnsiString;
begin
  if Step <> ssPostInstall then Exit;
  if WizardIsTaskSelected('portabledata') then
    SaveStringToFile(ExpandConstant('{app}\portable-data.flag'), 'portable' + #13#10, False);
  Runner := ExpandConstant('{app}\runtime\python.exe');
  FailureLog := ExpandConstant('{tmp}\SoundtrackDownloadError.txt');
  Arguments := '-B "' + ExpandConstant('{app}\setup\materialize_soundtrack_components.py') + '" "' +
    ExpandConstant('{app}') + '" "' + FailureLog + '"';
  if Exec(Runner, Arguments, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0) then Exit;
  if LoadStringFromFile(FailureLog, ErrorText) then Reason := WideString(ErrorText);
  if ActiveLanguage = 'zh' then RaiseException('下载上游组件失败。请检查网络或系统代理，确认可以访问 PyPI 和 GitHub 后重新运行安装。' + #13#10 + Reason)
  else RaiseException('Could not download upstream components. Check your network or proxy access to PyPI and GitHub, then run Setup again.' + #13#10 + Reason);
end;

function HasWebView: Boolean;
begin
  Result := RegisteredRuntime(HKLM32) or RegisteredRuntime(HKCU64) or RegisteredRuntime(HKCU32);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Release: Cardinal;
  ExitCode: Integer;
begin
  Result := '';
  if not RegQueryDWordValue(HKLM64, 'SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full', 'Release', Release) or (Release < 528040) then
  begin
    if ActiveLanguage = 'zh' then Result := '声轨需要 .NET Framework 4.8 或更高版本。'
    else Result := 'Soundtrack requires .NET Framework 4.8 or later.';
    Exit;
  end;
  if HasWebView then Exit;
  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) or not HasWebView then
  begin
    if ActiveLanguage = 'zh' then Result := 'WebView2 Runtime 安装失败。请联网后重试。'
    else Result := 'WebView2 Runtime could not be installed. Connect to the internet and try again.';
  end;
end;
