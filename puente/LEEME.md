# Puente de impresión PayPos · Pacha Sunset

Un solo programa para todas las cajas. Cada venta queda guardada en Supabase con su comanda, y el puente
de la laptop correspondiente la imprime en su impresora USB:

| Caja | Dónde sale la comanda |
|---|---|
| Caja 1 (barra principal) | Impresora USB de la **laptop de Caja 1** |
| Caja 2 (barra principal) | La misma impresora de la **laptop de Caja 1** (Caja 2 no necesita impresora) |
| Caja 3 (Cholet) | Impresora USB de la **laptop de Caja 3** |
| Caja 4 (VIP) | Impresora USB de la **laptop de Caja 4** |

- Si la impresora se apaga o se queda sin papel, la comanda **no se pierde**: vuelve a la cola y sale sola cuando
  la impresora vuelve. La página avisa en la caja si su impresora no está conectada.
- Una comanda nunca se imprime dos veces: cada una se reserva y se confirma en Supabase.
- No se imprimen comandas de hace más de 6 horas (por ejemplo, si la laptop estuvo apagada toda la noche).
- Cada caja se pasa sola al puente nuevo la primera vez que su laptop lo conecta con la impresora encontrada.

## Instalación (una vez por laptop)

1. La impresora térmica debe estar instalada en Windows (driver Epson) y conectada por USB.
2. Copia **la carpeta de esa caja** (trae su `config.json` con su cuenta) a la laptop, por ejemplo en
   `C:\PayPos\puente`.
3. Doble clic en **`INSTALAR.bat`**. Instala Node.js si falta, imprime un ticket de prueba y deja el puente
   funcionando en segundo plano, con arranque automático al encender la laptop.
4. Doble clic en **`ver-estado.bat`**: debe decir *Conectado a Supabase* y la impresora elegida.

## Archivos

| Archivo | Para qué |
|---|---|
| `INSTALAR.bat` | Instala y enciende el puente (se puede repetir sin problema) |
| `ver-estado.bat` | Muestra lo que va imprimiendo |
| `probar-impresora.bat` | Imprime un ticket de prueba |
| `listar-impresoras.bat` | Muestra las impresoras instaladas |
| `detener.bat` / `DESINSTALAR.bat` | Apaga el puente / lo quita del inicio automático |

## `config.json`

| Opción | Para qué |
|---|---|
| `correo`, `contrasena` | Cuenta del puente de esa caja (no es la cuenta del cajero) |
| `impresora` | Vacío = la busca sola (Epson / térmica USB). Si elige otra, copia aquí el nombre exacto de `listar-impresoras.bat` |
| `copias` | Copias de cada comanda (1 a 3) |
| `columnas` | 48 para papel de 80 mm; si las líneas salen cortadas, 42 |
| `acentos` | `true` imprime á, é, ñ; si salen símbolos raros, `false` |
| `logo` | `true` imprime el logo de Pacha |
| `tamano` | `normal` (comanda compacta) o `grande` (productos en letra doble) |

## Si algo no imprime

- **Sale texto raro en vez del ticket**: en Windows, Propiedades de la impresora → Opciones avanzadas →
  desactiva *Habilitar características de impresión avanzadas*.
- **"No encontré una impresora térmica"**: revisa el cable USB y que la impresora aparezca en Windows.
- **"ERROR de cuenta"**: el `config.json` no es el de esta caja o se cambió la contraseña.
- **"Sin conexión con Supabase"**: revisa el internet de la laptop; el puente reintenta solo.
- La laptop debe quedar encendida y con internet. `INSTALAR.bat` evita que se suspenda enchufada; revisa también
  que al cerrar la tapa no se suspenda (Panel de control → Opciones de energía → Elegir el comportamiento del cierre de la tapa).
