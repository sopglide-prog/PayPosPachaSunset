// PayPos · en celular el pedido es una barra abajo: se abre y se cierra
// al tocar "Tu pedido".
(() => {
  const panel = document.getElementById("panel-pedido");
  const cabecera = panel?.querySelector(".pedido-cabecera");
  if (!panel || !cabecera) return;

  const celular = window.matchMedia("(max-width: 700px)");

  cabecera.setAttribute("role", "button");
  cabecera.tabIndex = 0;

  function alternar() {
    if (!celular.matches) return;
    const abierto = panel.classList.toggle("abierto");
    cabecera.setAttribute("aria-expanded", String(abierto));
  }

  cabecera.addEventListener("click", alternar);
  cabecera.addEventListener("keydown", (evento) => {
    if (evento.key === "Enter" || evento.key === " ") {
      evento.preventDefault();
      alternar();
    }
  });

  // Al cobrar o vaciar, la barra vuelve a cerrarse.
  ["cobrar-pedido", "vaciar-pedido"].forEach((id) => {
    document.getElementById(id)?.addEventListener("click", () => {
      panel.classList.remove("abierto");
    });
  });
})();

// Ventas en pantallas bajas (laptops): usa siempre la vista compacta que
// antes solo tenía la Lenovo. El CSS solo la aplica si la pantalla es baja.
document.documentElement.classList.add("ventas-lenovo");
