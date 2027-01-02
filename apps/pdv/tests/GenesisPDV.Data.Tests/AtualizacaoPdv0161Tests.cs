using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A atualização direta para a 0.16.1 (o resto do orçamento no caixa; Fase 3, F3-B75; README › decisão 146) do banco do
/// caixa instalado: o da 0.16.0 (a R5, a última publicada) e o do 0.13.0 (o mais antigo em uso, que pula a R3, a R4 e a
/// R5), cada um com uma venda pendente na fila, na versão que ele grava (a v3 e a v1), e, na 0.16.0, uma venda
/// <b>suspensa com um orçamento importado</b> (o vínculo em <c>vendas_orcamento_locais</c>, as linhas em
/// <c>itens_venda_orcamento_locais</c> e o orçamento reservado no espelho). O anúncio guardado é o da API da R5 (a que está
/// no ar). A 0.16.1 não traz migração (os F3-B73 e F3-B74 só mudaram o código): o banco da 0.16.0 abre sem migração
/// pendente e sem a cópia <c>antes-migracao</c>, e o do 0.13.0 recebe todas, a <c>OrcamentosCaixa</c> por último, como na
/// R5. Pela inicialização de verdade (<see cref="InicializadorBanco"/>): a venda pendente sobe igual, e a suspensa volta
/// com o orçamento e com o que a renovação da reserva ao recuperá-la (F3-B74, <c>RenovarReservaOrcamentoAsync</c>) compara
/// com o espelho (o desconto, a base e cada linha), sem nenhuma coluna nova; o recurso da R5, o mesmo portão do F9 e do
/// "Salvar como orçamento" (F3-B73), abre pelo anúncio guardado, lido pelo <see cref="RepositorioCaixa"/> como o portão lê.
/// Desde o F4-B21 a árvore tem migração depois da 0.16.1 (<c>MigracoesDepoisDa0161</c>): o banco da 0.16.0 recebe só ela.
/// </summary>
public class AtualizacaoPdv0161Tests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Última migração do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>Última migração do <c>pdv-v0.16.0</c> (a da R5, F3-B63).</summary>
    private const string MigracaoPdv0160 = "20261228231452_OrcamentosCaixa";

    /// <summary>
    /// As migrações desta árvore depois da 0.16.1 (e da 0.17.0, que não trouxe nenhuma), na ordem: a <c>CreditoParcelas</c>
    /// (Fase 4, F4-B21) só põe colunas no espelho <c>parcelas_credito_pessoas</c> e volta o cursor do <c>pessoas</c>, sem
    /// mexer nas tabelas que a suspensa com orçamento grava.
    /// </summary>
    private static readonly string[] MigracoesDepoisDa0161 = ["20270102005100_CreditoParcelas"];

    /// <summary>O anúncio da API da R5 (F3-B65), como o caixa o guardou: a v3 da venda e os dois <c>orcamento.*</c> na v1.</summary>
    private const string AnuncioDaR5 =
        "{\"venda.finalizada\":[1,2,3],\"vasilhame.movimentado\":[1,2],\"venda.cancelada\":[1],\"auditoria.registros\":[1],"
        + "\"troca.registrada\":[1],\"vale.emitido\":[1],\"vale.utilizado\":[1],\"vale.cancelado\":[1],\"pessoa.criada_no_caixa\":[1],"
        + "\"orcamento.criado_no_caixa\":[1],\"orcamento.convertido\":[1]}";

    private static readonly int[] VersoesVendaDoPdv = [1, 2, 3];

    private static readonly string[] TabelasDaR5 = ["vendas_orcamento_locais", "itens_venda_orcamento_locais"];

    private static readonly Guid Sessao = Guid.CreateVersion7();
    private static readonly ContextoVenda Contexto = new(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, Sessao);
    private static readonly Guid Operador = Guid.CreateVersion7();

    [Theory]
    [InlineData(MigracaoPdv0160, 3, true)]
    [InlineData(MigracaoPdv0130, 1, false)]
    public async Task Atualizacao_direta_para_a_0161_guarda_a_fila_e_a_suspensa_com_orcamento(
        string migracaoInstalada, int versaoGravada, bool comOrcamento)
    {
        using var banco = new BancoTemporario();
        var (evento, payload) = await PrepararInstaladoAsync(banco, migracaoInstalada, versaoGravada);
        var suspensa = comOrcamento ? await SuspenderComOrcamentoAsync(banco) : null;

        var resultado = await banco.InicializarAsync();

        // Só as migrações depois das da tag instalada. A 0.16.1 não trouxe nenhuma: o banco da 0.16.0 abria sem migração e
        // sem a cópia "antes de atualizar o banco" (o que o README › decisão 146 e o roteiro da Treino, passo 1.3,
        // prometem). Desde o F4-B21 a árvore tem as `MigracoesDepoisDa0161`: este caso espera só elas, depois da
        // `OrcamentosCaixa`, com a cópia de antes; uma migração nova revê a lista (e, se mexer nas tabelas que a suspensa
        // grava, também o `SuspenderComOrcamentoAsync`, ver lá).
        Assert.False(resultado.BancoNovo);
        Assert.All(resultado.MigracoesAplicadas, m => Assert.True(string.CompareOrdinal(m, migracaoInstalada) > 0, m));
        if (migracaoInstalada == MigracaoPdv0130)
        {
            // O 0.13.0 pula a R3, a R4 e a R5: a `OrcamentosCaixa` vem junto, por último antes das desta árvore, com a cópia
            // de antes e as tabelas vazias.
            Assert.Equal(MigracaoPdv0160, resultado.MigracoesAplicadas[^(MigracoesDepoisDa0161.Length + 1)]);
            Assert.Equal(MigracoesDepoisDa0161, resultado.MigracoesAplicadas.TakeLast(MigracoesDepoisDa0161.Length));
            Assert.NotNull(resultado.ArquivoBackup);
            Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
            foreach (var tabela in TabelasDaR5)
            {
                Assert.Equal(0L, banco.Escalar($"select count(*) from {tabela}"));
            }
        }
        else
        {
            Assert.Equal(MigracoesDepoisDa0161, resultado.MigracoesAplicadas);
            Assert.NotNull(resultado.ArquivoBackup);
            Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
        }

        // A venda pendente sobe igual (o status, a versão, o payload e as tentativas).
        Assert.Equal(("pendente", (long)versaoGravada, payload, 3L), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select versao_schema from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select tentativas from eventos_saida where id = '{evento}'")!));

        if (suspensa is { } s)
        {
            await ConferirSuspensaComOrcamentoAsync(banco, s);
        }

        // O anúncio da R5 guardado abre o recurso do orçamento (o F9, o ORC + número e o "Salvar como orçamento") sem esperar
        // o handshake, pelo caminho do portão (`RecursoNuvem.OrcamentoR5`, aqui com o tipo em texto: o GenesisPDV.Sync fica
        // fora deste projeto); a venda nova continua na v3.
        Assert.Equal(AnuncioDaR5, (string?)banco.Escalar("select versoes_schema_nuvem from estado_conexao"));
        var caixa = new RepositorioCaixa(banco.Fabrica, banco.Relogio);
        Assert.True(await caixa.RecursoDisponivelAsync("orcamento.criado_no_caixa", 1, Ct));
        Assert.True(await caixa.RecursoDisponivelAsync("orcamento.convertido", 1, Ct));
        Assert.Equal(3, await caixa.VersaoParaGravarAsync("venda.finalizada", VersoesVendaDoPdv, Ct));

        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(Ct));
    }

    /// <summary>A venda suspensa com o orçamento importado, como a 0.16.0 a gravou, e o orçamento dela no espelho.</summary>
    private sealed record SuspensaComOrcamento(Guid VendaId, Guid OrcamentoId, decimal Total, string NumeroExibicao);

    /// <summary>
    /// A suspensa da 0.16.0: o orçamento 42 do ERP no espelho (dois itens, 3 x 10,00 e 2 x 5,00 com 0,50 de desconto no
    /// item, e 1,00 de desconto no total), reservado por este caixa, importado na venda (o vínculo com a base de 39,50) e a
    /// venda suspensa. Gravada pelo <see cref="RepositorioVendas"/> e pelos registros do espelho desta árvore, e não em SQL
    /// cru como no <c>AtualizacaoReleaseR5Tests</c>: a gravação da venda com orçamento é a da 0.16.0 (os F3-B73 e F3-B74 só
    /// acrescentaram a do orçamento salvo no caixa, sem mudar o esquema nem o mapeamento). Isso só vale enquanto o esquema
    /// dessas tabelas for o da <c>OrcamentosCaixa</c> (vendas, itens, os vínculos e as linhas do orçamento, o espelho do
    /// orçamento, as suspensas e a auditoria): o banco aqui ainda está nela, e uma migração futura que mude uma delas faz o
    /// INSERT do EF falhar aqui, na preparação. Aí esta gravação passa para SQL cru, fixando o esquema da 0.16.0.
    /// </summary>
    private static async Task<SuspensaComOrcamento> SuspenderComOrcamentoAsync(BancoTemporario banco)
    {
        var agora = banco.Relogio.Agora;
        var orcamentoId = Guid.CreateVersion7();
        var (itemA, itemB) = (Guid.CreateVersion7(), Guid.CreateVersion7());
        var (produtoA, produtoB) = (Guid.CreateVersion7(), Guid.CreateVersion7());
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<OrcamentoRegistro>().Add(new OrcamentoRegistro
            {
                Id = orcamentoId,
                Codigo = 42,
                LojaId = Contexto.LojaId,
                Nome = "CLIENTE DE TESTE",
                Data = DateOnly.FromDateTime(agora.UtcDateTime),
                DiasValidade = 15,
                ValidoAte = DateOnly.FromDateTime(agora.UtcDateTime).AddDays(15),
                Status = "aberto",
                DescontoValor = 1m,
                SubtotalBruto = 40m,
                Total = 38.50m,
                ReservadoTerminalId = Contexto.TerminalId,
                ReservadoAte = agora.AddHours(2),
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 7,
            });
            db.Set<ItemOrcamentoRegistro>().AddRange(
                Item(itemA, orcamentoId, 1, produtoA, "CERV BRAHMA LT 350ML", 3m, 10m, 0m, 30m, agora),
                Item(itemB, orcamentoId, 2, produtoB, "GELO 5KG", 2m, 5m, 0.50m, 9.50m, agora));
            await db.SaveChangesAsync(Ct);
        }

        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 42, Contexto, Operador, agora);
        venda.VincularOrcamento(new VinculoOrcamento(orcamentoId, "ORC00042", 1m, 39.50m, Vencido: false));
        venda.AdicionarItem(Produto(produtoA, 12m, "CERV BRAHMA LT 350ML"), 3m, "1", agora,
            orcamento: new DadosItemOrcamento(orcamentoId, itemA, 3m, 10m, 0m, 30m, true));
        venda.AdicionarItem(Produto(produtoB, 6m, "GELO 5KG"), 2m, "2", agora,
            orcamento: new DadosItemOrcamento(orcamentoId, itemB, 2m, 5m, 0.50m, 9.50m, true));
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        venda.Suspender();
        await repo.SuspenderAsync(venda, Operador, null, [new RegistroAuditoria("venda_suspensa", Operador, "venda", venda.Id, "Venda suspensa")], Ct);
        return new SuspensaComOrcamento(venda.Id, orcamentoId, venda.Total, venda.NumeroExibicao);
    }

    /// <summary>
    /// Depois da 0.16.1: a suspensa na lista (o mesmo total), relida com o orçamento (o vínculo, a parcela do desconto e as
    /// linhas com o preço do orçamento), o que a renovação da reserva compara igual ao espelho, e a importação do mesmo
    /// orçamento em outra venda deste caixa barrada pela suspensa.
    /// </summary>
    private static async Task ConferirSuspensaComOrcamentoAsync(BancoTemporario banco, SuspensaComOrcamento s)
    {
        SqliteConnection.ClearAllPools();
        var repo = new RepositorioVendas(new FabricaPdvDb(banco.Caminhos.ArquivoBanco), banco.Relogio);
        var resumo = Assert.Single(await repo.SuspensasAsync(Ct));
        Assert.Equal((s.VendaId, s.NumeroExibicao, s.Total, 2), (resumo.Id, resumo.NumeroExibicao, resumo.Total, resumo.Itens));

        var venda = (await repo.ObterAsync(s.VendaId, Ct))!;
        Assert.True(venda.Suspensa);
        Assert.Equal(new VinculoOrcamento(s.OrcamentoId, "ORC00042", 1m, 39.50m, false), venda.Orcamento);
        Assert.Equal((1m, s.Total), (venda.DescontoOrcamento, venda.Total));
        Assert.All(venda.Itens, i => Assert.Equal((OrigemPreco.Orcamento, false), (i.OrigemPreco, i.Cancelado)));

        // O que o `OrcamentoMudouDesdeAImportacao` (F3-B74) confere na recuperação: o desconto do total, a soma dos
        // `valor_total` do espelho contra a base e, linha a linha, a quantidade, o preço, o desconto e o valor do item.
        var consultas = new ConsultasVendaLocal(banco.Fabrica);
        var local = (await consultas.OrcamentoPorIdAsync(s.OrcamentoId, Ct))!;
        Assert.Equal(("aberto", Contexto.TerminalId), (local.Orcamento.Status, local.Orcamento.ReservadoTerminalId));
        Assert.Equal((venda.Orcamento!.DescontoValor, venda.Orcamento.BaseValorTotal), (local.Orcamento.DescontoValor, local.Itens.Sum(i => i.ValorTotal)));
        var doEspelho = local.Itens.ToDictionary(i => i.Id);
        Assert.Equal(2, venda.Itens.Count(i => i.Orcamento is not null));
        foreach (var dados in venda.Itens.Select(i => i.Orcamento!))
        {
            var item = doEspelho[dados.ItemOrcamentoId];
            Assert.Equal((item.Quantidade, item.PrecoUnitario, item.DescontoItem, item.ValorTotal), (dados.Quantidade, dados.PrecoUnitario, dados.DescontoItem, dados.ValorTotal));
        }

        var aberta = await consultas.VendaAbertaComOrcamentoAsync(s.OrcamentoId, null, Ct);
        Assert.Equal(new VendaComOrcamento(s.VendaId, s.NumeroExibicao, true), aberta);
    }

    /// <summary>
    /// O banco do caixa instalado: migrado até <paramref name="migracaoInstalada"/>, com o anúncio da R5 e a venda pendente
    /// na fila (na <paramref name="versaoGravada"/>).
    /// </summary>
    private static async Task<(string Evento, string Payload)> PrepararInstaladoAsync(
        BancoTemporario banco, string migracaoInstalada, int versaoGravada)
    {
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, Ct);
        }

        var evento = Guid.NewGuid().ToString("D");
        var payload = $"{{\"vendas\":{{\"id\":\"{Guid.NewGuid():D}\",\"numero\":41}}}}";
        using var conexao = banco.AbrirConexao();
        Executar(conexao, $"insert into estado_conexao (id, online, versoes_schema_nuvem) values (1, 1, '{AnuncioDaR5}')");
        Executar(conexao, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 41, 'venda.finalizada', {versaoGravada}, 'venda', "
            + $"'{Guid.NewGuid():D}', '2026-12-29T12:00:00.000Z', '2026-12-29T12:00:00.000Z', '{payload}', '{new string('b', 64)}', 'pendente', 3, '[]')");
        return (evento, payload);
    }

    private static ProdutoResolvido Produto(Guid id, decimal preco, string descricao) =>
        new(new ProdutoVenda(id, 1, null, descricao, "UN", preco));

    private static ItemOrcamentoRegistro Item(
        Guid id, Guid orcamentoId, int sequencia, Guid produtoId, string descricao, decimal quantidade, decimal preco, decimal desconto,
        decimal valorTotal, DateTimeOffset agora) => new()
        {
            Id = id,
            OrcamentoId = orcamentoId,
            Sequencia = sequencia,
            ProdutoId = produtoId,
            Descricao = descricao,
            Unidade = "UN",
            Quantidade = quantidade,
            PrecoUnitario = preco,
            DescontoItem = desconto,
            ValorTotal = valorTotal,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 7,
        };

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
