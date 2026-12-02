using System.Windows.Input;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using GenesisPDV.Core.Caixa;

namespace GenesisPDV.App.Comportamentos;

/// <summary>
/// O crachá do supervisor no campo Usuário (PDV 31.3; F3-B27): o leitor "digita" <c>U12</c> e o Enter; com o texto na
/// forma do crachá e o PIN ainda vazio, o Enter leva o foco ao PIN (<c>CampoCracha.Pin="{Binding #CampoSenha}"</c>) em
/// vez de tentar entrar sem ele — sem o "Usuário ou senha inválidos" e sem o <c>login_negado</c> do Enter vazio. Com o
/// PIN já digitado (ou outro texto), o Enter segue como antes. Quem reconhece o usuário pelo crachá é o autenticador;
/// aqui é só o foco. É uma <c>KeyBinding</c> de Enter no próprio campo: as do campo focado vêm antes das da tela (que
/// entram ou liberam), e a que não pode executar (<see cref="ICommand.CanExecute"/> falso) deixa a tecla seguir.
/// </summary>
public static class CampoCracha
{
    public static readonly AttachedProperty<InputElement?> PinProperty =
        AvaloniaProperty.RegisterAttached<TextBox, InputElement?>("Pin", typeof(CampoCracha));

    static CampoCracha()
    {
        PinProperty.Changed.AddClassHandler<TextBox>((caixa, e) =>
        {
            if (e.OldValue is null && e.NewValue is not null && !caixa.KeyBindings.Any(k => k.Command is ComandoPin))
            {
                caixa.KeyBindings.Add(new KeyBinding { Gesture = new KeyGesture(Key.Enter), Command = new ComandoPin(caixa) });
            }
        });
    }

    public static InputElement? GetPin(TextBox caixa) => caixa.GetValue(PinProperty);

    public static void SetPin(TextBox caixa, InputElement? valor) => caixa.SetValue(PinProperty, valor);

    /// <summary>O Enter do crachá: só com o texto na forma do crachá e o PIN vazio.</summary>
    private sealed class ComandoPin(TextBox caixa) : ICommand
    {
        public event EventHandler? CanExecuteChanged
        {
            add { }
            remove { }
        }

        public bool CanExecute(object? parameter) =>
            GetPin(caixa) is { } pin && Cracha.EhCracha(caixa.Text) && !(pin is TextBox campoPin && !string.IsNullOrEmpty(campoPin.Text));

        public void Execute(object? parameter)
        {
            if (GetPin(caixa) is { } pin)
            {
                Foco.Focar(pin);
            }
        }
    }
}
