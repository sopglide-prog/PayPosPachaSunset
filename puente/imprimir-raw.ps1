# Manda bytes ESC/POS directo a una impresora de Windows (modo RAW), sin pasar por el diseño del driver.
param([string]$Printer, [string]$Path, [string]$Doc = "PayPos")
$code = @"
using System; using System.Runtime.InteropServices;
public class PayPosRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static void Send(string printer, byte[] data, string doc) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("No se encontro la impresora '" + printer + "'. Revisa el nombre con: listar-impresoras.bat");
    try {
      var di = new DOCINFO(); di.pDocName = doc; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("La impresora no acepto el trabajo (error " + Marshal.GetLastWin32Error() + ")");
      try {
        StartPagePrinter(h); int w;
        if (!WritePrinter(h, data, data.Length, out w) || w != data.Length) throw new Exception("No se pudo enviar a la impresora (error " + Marshal.GetLastWin32Error() + ")");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
try {
  if (-not ("PayPosRawPrinter" -as [type])) { Add-Type -TypeDefinition $code -Language CSharp }
  [PayPosRawPrinter]::Send($Printer, [IO.File]::ReadAllBytes($Path), $Doc)
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message); exit 1
}
