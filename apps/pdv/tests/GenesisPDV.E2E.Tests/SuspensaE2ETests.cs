using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// A venda suspensa finalizada <b>dias depois</b> (Fase 3, F3-B23; PDV 22.3; README do PDV › decisão 110), o PDV de
/// verdade sem tela contra a API local: a venda A é suspensa, o caixa vende e envia B e C (números maiores), e A volta da
/// lista (destacada: mais de 24 h) e é finalizada com o <c>iniciada_em</c> de três dias antes e o número menor que os já
/// enviados. A nuvem aceita (a numeração só recusa o número muito <b>acima</b> do último conhecido, decisão 212 da API e o
/// "número plausível" do SEG-B15) e o ERP mostra as três, sem evento com erro.
/// <para>
/// Desde a release R3 (F3-B30) a API anuncia a onda, e o roteiro suspende pelo <c>Ctrl+Espaço</c> da tela (até o F3-B29
/// suspendia pelo repositório, o mesmo commit da tecla) e recupera pela lista. A auditoria <c>venda_suspensa</c> sobe com
/// o recurso. Os "dias depois" são a hora da suspensão e da abertura de A recuadas no banco local.
/// </para>
/// </summary>
public sealed class SuspensaE2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Suspensa_finalizada_dias_depois_com_numero_menor_que_os_ja_enviados_e_aceita_pela_nuvem()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        using var erp = await ErpE2E.EntrarAsync(estado);
        var c = estado.Catalogo;
        using var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada());
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[4]));
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixaId!.Value;
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();

        // 1. A venda A, suspensa pelo Ctrl+Espaço (a R3 anunciada no handshake) e recuada três dias.
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
        Assert.True(await servico.SuspensaoDisponivelAsync());
        await RoteiroE2E.IncluirAsync(pdv, venda, c.Lata.Ean);
        var a = servico.Atual!;
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Mensagem?.Contains("suspensa", StringComparison.Ordinal) == true,
            $"venda suspensa ({venda.Mensagem})");
        Assert.False(venda.MensagemEhErro);
        var diasAntes = DateTimeOffset.UtcNow.AddDays(-3);
        await using (var db = fabrica.CreateDbContext())
        {
            await db.Vendas.Where(v => v.Id == a.Id).ExecuteUpdateAsync(s => s.SetProperty(v => v.IniciadaEm, diasAntes));
            await db.Set<VendaSuspensaLocal>().Where(l => l.VendaId == a.Id).ExecuteUpdateAsync(s => s.SetProperty(l => l.SuspensaEm, diasAntes.AddMinutes(1)));
        }

        // 2. B e C, pagas e enviadas: números maiores que o de A.
        await RoteiroE2E.IncluirAsync(pdv, venda, c.Lata.Ean);
        var b = servico.Atual!;
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.IncluirAsync(pdv, venda, c.Lata.Ean);
        var cNumero = servico.Atual!.Numero;
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        Assert.True(a.Numero < b.Numero && b.Numero < cNumero);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "B e C enviadas", Esvaziar);
        Assert.Equal(cNumero, (await erp.TerminalAsync(terminal))["vendaUltimoNumero"]!.GetValue<long>());

        // 3. A volta da lista (destacada: mais de 24 h) e é paga.
        await venda.AtualizarSuspensasAsync();
        await venda.AbrirSuspensasAsync();
        var lista = Assert.IsType<DialogoVendasSuspensasViewModel>(venda.Dialogo);
        var linha = Assert.Single(lista.Linhas);
        Assert.True(linha.Antiga);
        Assert.Contains("HÁ MAIS DE 24 H", linha.Situacao, StringComparison.Ordinal);
        await venda.RecuperarSuspensaAsync(linha.Venda);
        Assert.Equal(a.Id, servico.Atual!.Id);
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "A enviada", Esvaziar);

        // 4. A nuvem aceitou A com o número menor e a abertura de dias antes; nada com erro; a numeração não voltou.
        await using (var db = fabrica.CreateDbContext())
        {
            var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada" && e.AgregadoId == a.Id);
            Assert.Equal(StatusEventoSaida.Confirmado, evento.Status);
        }

        var detalhe = await erp.ObterAsync($"api/vendas/{a.Id:D}");
        Assert.Equal(("finalizada", a.Numero), (detalhe["status"]!.GetValue<string>(), detalhe["numero"]!.GetValue<long>()));
        Assert.True(DateTimeOffset.Parse(detalhe["iniciadaEm"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture) < DateTimeOffset.UtcNow.AddDays(-2));
        var vendas = await erp.ObterAsync($"api/vendas?sessaoCaixaId={sessao:D}&treino=somente&tamanho=50");
        Assert.Equal(3, vendas["totais"]!["quantidade"]!.GetValue<int>());
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
        Assert.Equal(cNumero, (await erp.TerminalAsync(terminal))["vendaUltimoNumero"]!.GetValue<long>());
        await RoteiroE2E.EnviarAuditoriaAsync(pdv);
        Assert.True(await erp.AuditoriaAsync("venda_suspensa", "pdv") >= 1, "venda_suspensa na auditoria da nuvem");
        Assert.True(await erp.AuditoriaAsync("venda_recuperada", "pdv") >= 1, "venda_recuperada na auditoria da nuvem");
    }
}
