using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace Monad.Desktop {
    internal static class Program {
        [STAThread]
        static int Main(string[] args) {
            try {
                string bin = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
                string root = Path.GetFullPath(Path.Combine(bin, @"..\.."));
                string script = Path.Combine(root, @"05-ops\scripts\monad-local.ps1");
                if (!File.Exists(script)) {
                    MessageBox.Show("未找到启动脚本 05-ops\\scripts\\monad-local.ps1，请确认工作台目录完整。", "Monad Workbench", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return 1;
                }
                string ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                string option = args.Length > 0 ? args[0] : "--open";
                var info = new ProcessStartInfo(ps, "-NoLogo -NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + option) {
                    WorkingDirectory = root,
                    UseShellExecute = false
                };
                using (var proc = Process.Start(info)) {
                    return proc != null ? 0 : 1;
                }
            } catch (Exception ex) {
                MessageBox.Show("Monad Workbench 启动失败：" + ex.Message, "Monad Workbench", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }
}
