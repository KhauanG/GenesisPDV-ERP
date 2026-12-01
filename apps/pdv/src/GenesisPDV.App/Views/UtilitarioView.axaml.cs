using System.ComponentModel;
using Avalonia.Controls;
using Avalonia.Input;
using GenesisPDV.App.Comportamentos;
using GenesisPDV.App.ViewModels;

namespace GenesisPDV.App.Views;

/// <summary>
/// O modo utilitário (PDV 7.2; F3-B26): as teclas da consulta de preço e da tabela de preços são as do mapa de atalhos (as
/// mesmas da venda), ligadas aqui; o <c>Esc</c> fica fixo (sair). Fechada a consulta, o foco volta à tela.
/// </summary>
public partial class UtilitarioView : UserControl
{
    private readonly List<KeyBinding> _teclas = [];
    private UtilitarioViewModel? _vm;

    public UtilitarioView() => InitializeComponent();

    protected override void OnDataContextChanged(EventArgs e)
    {
        base.OnDataContextChanged(e);
        if (_vm is not null)
        {
            _vm.PropertyChanged -= AoMudar;
        }

        foreach (var k in _teclas)
        {
            KeyBindings.Remove(k);
        }

        _teclas.Clear();
        _vm = DataContext as UtilitarioViewModel;
        if (_vm is null)
        {
            return;
        }

        _vm.PropertyChanged += AoMudar;
        foreach (var (gesto, acao) in _vm.Consultas.Teclas("Escape"))
        {
            var ligacao = new KeyBinding { Gesture = gesto, Command = _vm.AbrirConsultaCommand, CommandParameter = acao };
            KeyBindings.Add(ligacao);
            _teclas.Add(ligacao);
        }
    }

    private void AoMudar(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(UtilitarioViewModel.Consulta) && _vm is { Consulta: null })
        {
            Foco.Focar(this);
        }
    }
}
