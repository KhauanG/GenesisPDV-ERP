using System.ComponentModel;
using Avalonia.Controls;
using Avalonia.Input;
using GenesisPDV.App.Comportamentos;
using GenesisPDV.App.ViewModels;

namespace GenesisPDV.App.Views;

public partial class AberturaCaixaView : UserControl
{
    private readonly List<KeyBinding> _teclasConsultas = [];
    private AberturaCaixaViewModel? _vm;

    public AberturaCaixaView() => InitializeComponent();

    protected override void OnDataContextChanged(EventArgs e)
    {
        base.OnDataContextChanged(e);
        if (_vm is not null)
        {
            _vm.PropertyChanged -= AoMudar;
        }

        foreach (var k in _teclasConsultas)
        {
            KeyBindings.Remove(k);
        }

        _teclasConsultas.Clear();
        _vm = DataContext as AberturaCaixaViewModel;
        if (_vm is not null)
        {
            _vm.PropertyChanged += AoMudar;
            // A consulta de preço e a tabela sem caixa aberto (F3-B26): as teclas do mapa, menos a que cair no F2 da tela.
            foreach (var (gesto, acao) in _vm.Consultas.Teclas("F2"))
            {
                var ligacao = new KeyBinding { Gesture = gesto, Command = _vm.AbrirConsultaCommand, CommandParameter = acao };
                KeyBindings.Add(ligacao);
                _teclasConsultas.Add(ligacao);
            }
        }
    }

    /// <summary>Fechado o contador, a liberação ou a consulta, o foco volta ao fundo de troco (PDV 32.8: sempre um foco definido).</summary>
    private void AoMudar(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(AberturaCaixaViewModel.Contador) or nameof(AberturaCaixaViewModel.Liberacao)
                or nameof(AberturaCaixaViewModel.Consulta)
            && _vm is { Contador: null, Liberacao: null, Consulta: null })
        {
            Foco.Focar(CampoFundo);
        }
    }
}
