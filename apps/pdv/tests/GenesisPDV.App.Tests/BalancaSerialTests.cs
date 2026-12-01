using System.Text;
using GenesisPDV.Hardware.Balanca;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Balança serial do caixa (PDV 6.5, 10.7; 10.10, os critérios da balança serial; Fase 3, F3-B22, D129), sem balança de
/// verdade: os protocolos (Toledo P03, o padrão, e as variações Filizola, Urano, Elgin DP e ENQ genérico) com os quadros
/// escritos à mão; a <see cref="BalancaSerial"/> com a porta simulada (o pedido, a resposta em pedaços, o lixo antes, a
/// porta ausente, sem resposta e fora do protocolo); a <see cref="PesagemBalanca"/> (2 leituras iguais, o instável até o
/// tempo de espera, o mínimo, o negativo, a sobrecarga e a falha); as chaves <c>balanca.*</c>. A balança de verdade fica no
/// roteiro manual (<c>docs/implantacao/roteiro-balanca-serial.md</c>).
/// </summary>
public class BalancaSerialTests
{
    private const char Stx = '\u0002';
    private const char Etx = '\u0003';

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static byte[] Bytes(string texto) => Encoding.ASCII.GetBytes(texto);

    private static LeituraPeso Ler(ProtocoloBalanca protocolo, string resposta)
    {
        var variante = ProtocolosBalanca.De(protocolo);
        Assert.True(ProtocolosBalanca.TentarQuadro(Bytes(resposta), variante, out var conteudo), $"quadro de {resposta}");
        return ProtocolosBalanca.Interpretar(conteudo, variante);
    }

    public static TheoryData<ProtocoloBalanca, string, decimal> Pesos() => new()
    {
        // Toledo P03 (Prix 3 e 4): 5 dígitos com 3 casas implícitas; a Prix 4 também manda 6.
        { ProtocoloBalanca.ToledoP03, $"{Stx}01234{Etx}", 1.234m },
        { ProtocoloBalanca.ToledoP03, $"{Stx}00795{Etx}", 0.795m },
        { ProtocoloBalanca.ToledoP03, $"{Stx}015000{Etx}", 15.000m },
        { ProtocoloBalanca.ToledoP03, $"{Stx}00000{Etx}", 0m },
        // O lixo antes do STX (o fim de uma resposta cortada) é ignorado, também quando fecha com o ETX (a balança no
        // modo de transmissão contínua: o pedaço "34" do quadro anterior nunca vira 0,034 kg).
        { ProtocoloBalanca.ToledoP03, $"\r\n99{Stx}00795{Etx}", 0.795m },
        { ProtocoloBalanca.ToledoP03, $"34{Etx}{Stx}01234{Etx}", 1.234m },
        { ProtocoloBalanca.ToledoP03, $"{Etx}{Stx}{Etx}{Stx}00795{Etx}", 0.795m },
        { ProtocoloBalanca.Filizola, $"{Stx}02500{Etx}", 2.500m },
        { ProtocoloBalanca.Filizola, $"500{Etx}{Stx}02500{Etx}", 2.500m },
        { ProtocoloBalanca.Urano, " 1,234 kg\r", 1.234m },
        { ProtocoloBalanca.Urano, $"{Stx}  0,398kg{Etx}", 0.398m },
        { ProtocoloBalanca.Elgin, $"{Stx}01,590{Etx}", 1.590m },
        { ProtocoloBalanca.Elgin, $"{Stx}00398\r", 0.398m },
        { ProtocoloBalanca.Enq, "0.795\r\n", 0.795m },
        { ProtocoloBalanca.Enq, "\r\n0012345\n", 12.345m },
    };

    [Theory]
    [MemberData(nameof(Pesos))]
    public void Cada_protocolo_le_o_peso_do_seu_quadro(ProtocoloBalanca protocolo, string resposta, decimal peso)
    {
        var leitura = Ler(protocolo, resposta);
        Assert.Equal((peso, true, false, false), (leitura.PesoKg, leitura.Estavel, leitura.Negativo, leitura.Sobrecarga));
    }

    [Theory]
    [InlineData(ProtocoloBalanca.ToledoP03)]
    [InlineData(ProtocoloBalanca.Filizola)]
    [InlineData(ProtocoloBalanca.Elgin)]
    public void Instavel_negativo_e_sobrecarga_vem_como_a_letra_repetida(ProtocoloBalanca protocolo)
    {
        Assert.False(Ler(protocolo, $"{Stx}IIIII{Etx}").Estavel);
        Assert.True(Ler(protocolo, $"{Stx}NNNNN{Etx}").Negativo);
        Assert.True(Ler(protocolo, $"{Stx}SSSSS{Etx}").Sobrecarga);
        var negativo = Ler(ProtocoloBalanca.Enq, "-0,120\r");
        Assert.Equal((-0.120m, false, true), (negativo.PesoKg, negativo.Estavel, negativo.Negativo));
    }

    [Theory]
    [InlineData(ProtocoloBalanca.ToledoP03, "\u0002ABCDE\u0003")]
    [InlineData(ProtocoloBalanca.ToledoP03, "\u00021234567\u0003")]
    [InlineData(ProtocoloBalanca.ToledoP03, "\u0002I0123\u0003")]
    [InlineData(ProtocoloBalanca.ToledoP03, "\u00021,2,3\u0003")]
    [InlineData(ProtocoloBalanca.Urano, "PESO 1,234\r")]
    [InlineData(ProtocoloBalanca.Enq, "12-34\r")]
    // O pedaço de um quadro cortado nunca é peso: menos de 5 dígitos sem separador, o separador sem dígito antes ou com
    // mais de 3 casas (nas variantes sem o STX obrigatório, é o que as protege).
    [InlineData(ProtocoloBalanca.ToledoP03, "\u000234\u0003")]
    [InlineData(ProtocoloBalanca.Elgin, "34\r")]
    [InlineData(ProtocoloBalanca.Elgin, "0398\r")]
    [InlineData(ProtocoloBalanca.Urano, ",234 kg\r")]
    [InlineData(ProtocoloBalanca.Urano, "1,\r")]
    [InlineData(ProtocoloBalanca.Enq, "1.2345\r")]
    public void Resposta_fora_do_protocolo_e_falha_de_comunicacao(ProtocoloBalanca protocolo, string resposta)
    {
        var falha = Assert.Throws<FalhaBalancaException>(() => Ler(protocolo, resposta));
        Assert.Contains($"fora do protocolo {ProtocolosBalanca.De(protocolo).Nome}", falha.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void O_quadro_so_fecha_no_fim_do_protocolo()
    {
        var toledo = ProtocolosBalanca.De(ProtocoloBalanca.ToledoP03);
        // A Toledo fecha no ETX: o CR sozinho não fecha, e a resposta pela metade espera o resto.
        Assert.False(ProtocolosBalanca.TentarQuadro(Bytes("01234\r"), toledo, out _));
        Assert.False(ProtocolosBalanca.TentarQuadro(Bytes($"{Stx}012"), toledo, out _));
        // A Toledo e a Filizola sempre mandam o STX: o que fecha sem ele é o fim de um quadro cortado, e espera o próximo.
        Assert.False(ProtocolosBalanca.TentarQuadro(Bytes($"01234{Etx}"), toledo, out _));
        Assert.False(ProtocolosBalanca.TentarQuadro(Bytes($"34{Etx}{Stx}012"), ProtocolosBalanca.De(ProtocoloBalanca.Filizola), out _));
        // O fim de quadro sem nada antes (o CR LF que sobrou) é pulado.
        Assert.False(ProtocolosBalanca.TentarQuadro(Bytes($"{Etx}\r\n"), ProtocolosBalanca.De(ProtocoloBalanca.Enq), out _));
        Assert.True(ProtocolosBalanca.TentarQuadro(Bytes("01234\r"), ProtocolosBalanca.De(ProtocoloBalanca.Urano), out var conteudo));
        Assert.Equal("01234", Encoding.ASCII.GetString(conteudo));
    }

    /// <summary>
    /// A balança do outro lado do cabo: ao receber o ENQ, põe a próxima resposta na entrada (em pedaços, como chega pela
    /// serial). Sem resposta, a leitura dá o tempo limite.
    /// </summary>
    private sealed class PortaBalancaSimulada : IPortaSerialLeitura
    {
        public Queue<string[]> Respostas { get; } = new();

        public List<byte> Escrito { get; } = [];

        public Queue<byte[]> Entrada { get; } = new();

        public int Aberturas { get; private set; }

        public int Descartes { get; private set; }

        public bool Fechada { get; private set; }

        public Exception? FalhaAoAbrir { get; set; }

        public void Abrir()
        {
            if (FalhaAoAbrir is not null)
            {
                throw FalhaAoAbrir;
            }

            Aberturas++;
            Fechada = false;
        }

        public void Escrever(byte[] dados)
        {
            Escrito.AddRange(dados);
            if (dados.SequenceEqual(new[] { ProtocolosBalanca.Enq }) && Respostas.TryDequeue(out var pedacos))
            {
                foreach (var pedaco in pedacos)
                {
                    Entrada.Enqueue(Bytes(pedaco));
                }
            }
        }

        public int Ler(byte[] buffer, int deslocamento, int quantidade)
        {
            if (!Entrada.TryDequeue(out var pedaco))
            {
                throw new TimeoutException("A operação atingiu o tempo limite.");
            }

            pedaco.CopyTo(buffer, deslocamento);
            return pedaco.Length;
        }

        public void DescartarEntrada()
        {
            Descartes++;
            Entrada.Clear();
        }

        public void Dispose() => Fechada = true;
    }

    private static ConfiguracaoBalancaSerial Toledo(string porta = "COM3") => new()
    {
        Modelo = ModeloBalanca.Toledo,
        Protocolo = ProtocoloBalanca.ToledoP03,
        Porta = porta,
        TimeoutMs = 500,
    };

    [Fact]
    public async Task Balanca_serial_pede_com_ENQ_le_a_resposta_em_pedacos_e_mantem_a_porta_aberta()
    {
        var porta = new PortaBalancaSimulada();
        ConfiguracaoBalancaSerial? recebida = null;
        porta.Respostas.Enqueue([$"{Stx}0", "07", $"95{Etx}"]);
        porta.Respostas.Enqueue([$"{Stx}IIIII{Etx}"]);
        var configuracao = Toledo() with { Baud = 4800, Paridade = ParidadeSerial.Par, Bits = 7 };
        using var balanca = new BalancaSerial(configuracao, c => { recebida = c; return porta; });

        // A sobra de um pedido anterior é descartada antes do pedido.
        porta.Entrada.Enqueue(Bytes($"{Stx}99999{Etx}"));
        var leitura = await balanca.LerPesoAsync(Ct);
        Assert.Equal((0.795m, true), (leitura.PesoKg, leitura.Estavel));
        Assert.Equal(new byte[] { ProtocolosBalanca.Enq }, porta.Escrito);
        Assert.Same(configuracao, recebida);

        Assert.False((await balanca.LerPesoAsync(Ct)).Estavel);
        // A balança no modo contínuo: o pedaço do quadro em andamento chega depois do descarte, com o ETX; o peso é o do
        // quadro completo que vem a seguir.
        porta.Respostas.Enqueue(["34", $"{Etx}{Stx}012", $"34{Etx}"]);
        var continua = await balanca.LerPesoAsync(Ct);
        Assert.Equal((1.234m, true), (continua.PesoKg, continua.Estavel));
        // A porta abriu uma vez para as leituras, descartou a entrada antes de cada pedido e fecha no Dispose.
        Assert.Equal((1, 3, false), (porta.Aberturas, porta.Descartes, porta.Fechada));
        balanca.Dispose();
        Assert.True(porta.Fechada);
    }

    [Fact]
    public async Task Sem_resposta_porta_ocupada_e_lixo_sem_fim_sao_falha_de_comunicacao()
    {
        // Sem resposta: falha com o tempo, a porta fecha e a leitura seguinte a abre de novo.
        var porta = new PortaBalancaSimulada();
        using (var balanca = new BalancaSerial(Toledo(), _ => porta))
        {
            var falha = await Assert.ThrowsAsync<FalhaBalancaException>(() => balanca.LerPesoAsync(Ct));
            Assert.Equal("A balança na porta COM3 não respondeu em 500 ms.", falha.Message);
            Assert.True(porta.Fechada);
            porta.Respostas.Enqueue([$"{Stx}01000{Etx}"]);
            Assert.Equal(1.000m, (await balanca.LerPesoAsync(Ct)).PesoKg);
            Assert.Equal(2, porta.Aberturas);
        }

        // A porta que não existe ou está com outro programa.
        var ocupada = new PortaBalancaSimulada { FalhaAoAbrir = new UnauthorizedAccessException("Acesso negado à porta COM3.") };
        using (var balanca = new BalancaSerial(Toledo(), _ => ocupada))
        {
            var falha = await Assert.ThrowsAsync<FalhaBalancaException>(() => balanca.LerPesoAsync(Ct));
            Assert.Equal("Balança na porta COM3 sem comunicação (Acesso negado à porta COM3.).", falha.Message);
        }

        // A balança respondeu, mas sem um quadro do protocolo até o tempo limite (a Toledo sem o STX): fora do protocolo,
        // não "não respondeu".
        var semStx = new PortaBalancaSimulada();
        semStx.Respostas.Enqueue([$"01234{Etx}"]);
        using (var balanca = new BalancaSerial(Toledo(), _ => semStx))
        {
            var falha = await Assert.ThrowsAsync<FalhaBalancaException>(() => balanca.LerPesoAsync(Ct));
            Assert.Equal("A balança na porta COM3 respondeu fora do protocolo Toledo P03: confira o modelo, o protocolo, a velocidade e a paridade.", falha.Message);
            Assert.True(semStx.Fechada);
        }

        // A velocidade errada: só lixo, sem o ETX.
        var lixo = new PortaBalancaSimulada();
        lixo.Respostas.Enqueue([.. Enumerable.Repeat("þþþþþþþþ", 10)]);
        using (var balanca = new BalancaSerial(Toledo(), _ => lixo))
        {
            var falha = await Assert.ThrowsAsync<FalhaBalancaException>(() => balanca.LerPesoAsync(Ct));
            Assert.Contains("sem o fim do protocolo Toledo P03", falha.Message, StringComparison.Ordinal);
            Assert.True(lixo.Fechada);
        }

        // A porta em branco nunca chega à serial do sistema: falha de comunicação, não exceção solta.
        using (var balanca = new BalancaSerial(Toledo(string.Empty)))
        {
            await Assert.ThrowsAsync<FalhaBalancaException>(() => balanca.LerPesoAsync(Ct));
        }
    }

    /// <summary>O relógio da pesagem: só anda quando a espera entre as leituras manda.</summary>
    private sealed class TempoManual : TimeProvider
    {
        private long _ticks;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;

        public override long GetTimestamp() => _ticks;

        public Task Esperar(TimeSpan quanto, CancellationToken ct)
        {
            _ticks += quanto.Ticks;
            return Task.CompletedTask;
        }
    }

    private static Task<ResultadoPesagem> PesarAsync(BalancaSimulada balanca, decimal minimo = 0.010m, int limiteMs = 1000)
    {
        var tempo = new TempoManual();
        return new PesagemBalanca(balanca, tempo, tempo.Esperar).PesarAsync(minimo, TimeSpan.FromMilliseconds(limiteMs), Ct);
    }

    private static LeituraPeso Estavel(decimal peso) => new(peso, true);

    [Fact]
    public async Task Peso_estavel_sao_duas_leituras_iguais_seguidas()
    {
        var balanca = new BalancaSimulada();
        foreach (var leitura in new[] { new LeituraPeso(0m, false), Estavel(0.500m), Estavel(0.795m), Estavel(0.795m) })
        {
            balanca.Leituras.Enqueue(leitura);
        }

        var resultado = await PesarAsync(balanca);
        Assert.Equal((SituacaoPesagem.Estavel, 0.795m, 4), (resultado.Situacao, resultado.PesoKg, balanca.Pedidos));
        Assert.Empty(resultado.Mensagem);

        // A leitura instável no meio quebra a sequência.
        balanca = new BalancaSimulada();
        foreach (var leitura in new[] { Estavel(0.795m), new LeituraPeso(0.795m, false), Estavel(0.795m), Estavel(0.795m) })
        {
            balanca.Leituras.Enqueue(leitura);
        }

        Assert.Equal((SituacaoPesagem.Estavel, 4), ((await PesarAsync(balanca)).Situacao, balanca.Pedidos));

        // Bipado antes de pôr o produto (o que o diálogo pede): o prato vazio parado não encerra a pesagem; o produto que
        // chega dentro do tempo de espera entra sozinho, sem Enter.
        balanca = new BalancaSimulada();
        foreach (var leitura in new[] { Estavel(0m), Estavel(0m), Estavel(0.795m), Estavel(0.795m) })
        {
            balanca.Leituras.Enqueue(leitura);
        }

        resultado = await PesarAsync(balanca);
        Assert.Equal((SituacaoPesagem.Estavel, 0.795m, 4), (resultado.Situacao, resultado.PesoKg, balanca.Pedidos));
    }

    [Fact]
    public async Task Instavel_ate_o_tempo_de_espera_e_o_minimo_negativo_sobrecarga_e_falha()
    {
        // Instável o tempo todo: 1 s de espera com 100 ms entre as leituras = 11 leituras e "Peso instável".
        var instavel = new BalancaSimulada { Instavel = true };
        var resultado = await PesarAsync(instavel);
        Assert.Equal((SituacaoPesagem.Instavel, PesagemBalanca.MensagemInstavel, 11), (resultado.Situacao, resultado.Mensagem, instavel.Pedidos));
        Assert.True(resultado.TentaDeNovo);
        // Com a espera menor que uma leitura, ainda são duas (a segunda poderia estabilizar).
        instavel = new BalancaSimulada { Instavel = true };
        Assert.Equal((SituacaoPesagem.Instavel, 2), ((await PesarAsync(instavel, limiteMs: 1)).Situacao, instavel.Pedidos));

        // O mínimo (0,010) é recusado igual ou abaixo, só no fim do tempo de espera (11 leituras, como o instável: até lá
        // é o produto que ainda não chegou ao prato); 0,011 passa.
        var vazio = new BalancaSimulada { PesoKg = 0m };
        var abaixo = await PesarAsync(vazio);
        Assert.Equal((SituacaoPesagem.AbaixoDoMinimo, 0m, 11, true), (abaixo.Situacao, abaixo.PesoKg, vazio.Pedidos, abaixo.TentaDeNovo));
        // O produto tirado do prato no fim da espera também é o mínimo, não o instável.
        vazio = new BalancaSimulada { PesoKg = 0m };
        vazio.Leituras.Enqueue(Estavel(0.500m));
        Assert.Equal((SituacaoPesagem.AbaixoDoMinimo, 2), ((await PesarAsync(vazio, limiteMs: 1)).Situacao, vazio.Pedidos));
        var minimo = await PesarAsync(new BalancaSimulada { PesoKg = 0.010m });
        Assert.Equal((SituacaoPesagem.AbaixoDoMinimo, PesagemBalanca.MensagemAbaixoDoMinimo(0.010m)), (minimo.Situacao, minimo.Mensagem));
        Assert.Contains("(0,010 kg)", minimo.Mensagem, StringComparison.Ordinal);
        var acima = await PesarAsync(new BalancaSimulada { PesoKg = 0.011m });
        Assert.Equal((SituacaoPesagem.Estavel, 0.011m), (acima.Situacao, acima.PesoKg));

        // O negativo e a sobrecarga voltam na hora, com a mensagem; a falha é a SemComunicacao, sem nova tentativa.
        Assert.Equal(PesagemBalanca.MensagemNegativo, (await PesarAsync(new BalancaSimulada { PesoKg = -0.120m })).Mensagem);
        var sobrecarga = new BalancaSimulada();
        sobrecarga.Leituras.Enqueue(new LeituraPeso(0m, false) { Sobrecarga = true });
        Assert.Equal(SituacaoPesagem.Sobrecarga, (await PesarAsync(sobrecarga)).Situacao);
        var falha = await PesarAsync(new BalancaSimulada { SemComunicacao = true });
        Assert.Equal((SituacaoPesagem.SemComunicacao, "Balança sem comunicação.", false), (falha.Situacao, falha.Mensagem, falha.TentaDeNovo));
    }

    [Fact]
    public void Chaves_da_balanca_vao_e_voltam_e_o_padrao_e_sem_balanca()
    {
        // Sem nenhuma chave: desligada (D129), com os padrões da PDV 6.5.
        var padrao = ChavesBalanca.Ler(new Dictionary<string, string>());
        Assert.Equal(ConfiguracaoBalancaSerial.Padrao, padrao);
        Assert.Equal((ModeloBalanca.Nenhuma, false, 9600, 8, ParidadeSerial.Nenhuma, 2000, 0.010m),
            (padrao.Modelo, padrao.Configurada, padrao.Baud, padrao.Bits, padrao.Paridade, padrao.TimeoutMs, padrao.PesoMinimoKg));
        Assert.Null(padrao.Validar());
        Assert.Equal("nenhuma", padrao.Descricao);

        var urano = new ConfiguracaoBalancaSerial
        {
            Modelo = ModeloBalanca.Urano,
            Protocolo = ProtocoloBalanca.Urano,
            Porta = "COM4",
            Baud = 2400,
            Paridade = ParidadeSerial.Impar,
            Bits = 7,
            TimeoutMs = 1500,
            PesoMinimoKg = 0.005m,
        };
        var chaves = ChavesBalanca.Escrever(urano);
        Assert.Equal(ChavesBalanca.Todas.Order(StringComparer.Ordinal), chaves.Keys.Order(StringComparer.Ordinal));
        Assert.Equal("\"urano\"", chaves[ChavesBalanca.Protocolo]);
        Assert.Equal("\"impar\"", chaves[ChavesBalanca.Paridade]);
        Assert.Equal(urano, ChavesBalanca.Ler(chaves));
        Assert.Equal("Urano em COM4, 2400 7O1, espera 1500 ms, mínimo 0,005 kg", urano.Descricao);

        // Só o modelo: o protocolo dele; valores fora da faixa ou ilegíveis voltam ao padrão.
        var soModelo = ChavesBalanca.Ler(new Dictionary<string, string>
        {
            [ChavesBalanca.Modelo] = "\"generica\"",
            [ChavesBalanca.Baud] = "1234",
            [ChavesBalanca.Bits] = "\"oito\"",
            [ChavesBalanca.TimeoutMs] = "99999",
            [ChavesBalanca.PesoMinimoKg] = "0.0001",
            [ChavesBalanca.Paridade] = "\"marca\"",
        });
        Assert.Equal((ProtocoloBalanca.Enq, 9600, 8, 2000, 0.010m, ParidadeSerial.Nenhuma),
            (soModelo.Protocolo, soModelo.Baud, soModelo.Bits, soModelo.TimeoutMs, soModelo.PesoMinimoKg, soModelo.Paridade));
        Assert.Equal(ProtocoloBalanca.ToledoP03, ConfiguracaoBalancaSerial.ProtocoloDoModelo(ModeloBalanca.Toledo));
        Assert.Equal(ProtocoloBalanca.Filizola, ConfiguracaoBalancaSerial.ProtocoloDoModelo(ModeloBalanca.Filizola));
        Assert.Equal(ProtocoloBalanca.Elgin, ConfiguracaoBalancaSerial.ProtocoloDoModelo(ModeloBalanca.Elgin));
    }

    [Fact]
    public void Validacao_da_configuracao_da_balanca()
    {
        var toledo = Toledo() with { TimeoutMs = 2000 };
        Assert.Null(toledo.Validar());
        Assert.Equal("Informe a porta serial da balança (ex.: COM3).", (toledo with { Porta = " " }).Validar());
        Assert.StartsWith("Velocidade da balança:", (toledo with { Baud = 1200 }).Validar(), StringComparison.Ordinal);
        Assert.Equal("Bits de dados da balança: 7 ou 8.", (toledo with { Bits = 6 }).Validar());
        Assert.Equal("Tempo de espera da balança: de 200 a 5000 ms.", (toledo with { TimeoutMs = 199 }).Validar());
        Assert.Equal("Tempo de espera da balança: de 200 a 5000 ms.", (toledo with { TimeoutMs = 5001 }).Validar());
        Assert.Null((toledo with { TimeoutMs = 200 }).Validar());
        foreach (var minimo in new[] { 0m, 1.001m, 0.0105m })
        {
            Assert.Equal("Peso mínimo da balança: de 0,001 a 1 kg, com até 3 casas.", (toledo with { PesoMinimoKg = minimo }).Validar());
        }

        Assert.Null((toledo with { PesoMinimoKg = 1m }).Validar());
        // Sem balança, os campos não importam.
        Assert.Null(new ConfiguracaoBalancaSerial { Porta = null, Baud = 1 }.Validar());
    }
}
